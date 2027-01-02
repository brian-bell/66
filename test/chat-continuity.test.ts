import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import { chatEffort } from "../src/chat-effort.ts";
import { buildApp } from "../src/app.ts";
import { ChatContinuation } from "../src/chat-revisions.ts";
import { gatewayConfiguration } from "../src/gateway-configuration.ts";
import { createGateway } from "../src/gateway.ts";
import { openPiSession } from "../src/pi-session.ts";
import type { ChatMessage, Transcript } from "../shared/contracts/chat.ts";
import { freePort } from "./fixtures/free-port.ts";

const ownerToken = "synthetic-owner";
const host = "127.0.0.1:3066";
const headers = { host, authorization: "Bearer " + ownerToken, origin: "http://" + host };
const settings = { accountId: "a".repeat(32), gatewayId: "testing", token: "test-only",
  modelId: "openai/gpt-6.3-astra", contextWindow: 128_000 };
const image = { mimeType: "image/png" as const,
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lT8AAAAASUVORK5CYII=" };

async function scratch(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "66-continuity-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return join(path, "pi.sqlite");
}

test("adaptive effort conserves simple turns and escalates compound work", () => {
  assert.equal(chatEffort("Text Sam I'm outside."), "low");
  assert.equal(chatEffort("Thanks!", { effort: "high" }), "high");
  assert.equal(chatEffort("Thanks!"), "low");
  assert.equal(chatEffort("Translate the caption", { image }), "medium");
  assert.equal(chatEffort("Compare these two plots", { image }), "high");
  assert.equal(chatEffort("What changed since lunch?"), "medium");
  assert.equal(chatEffort("Plan a route with these constraints"), "high");
  assert.equal(chatEffort("Rewrite the proof and debug my reasoning"), "high");
});

test("model defaults respect explicit deployments and reject malformed overrides", () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: settings.accountId, CLOUDFLARE_GATEWAY_ID: settings.gatewayId,
    CLOUDFLARE_API_TOKEN: settings.token, GATEWAY_MODEL: settings.modelId };
  assert.equal(gatewayConfiguration(env).contextWindow, settings.contextWindow);
  assert.equal(gatewayConfiguration({ ...env, GATEWAY_MODEL: "openai/gpt-6.1-terra" }).contextWindow, 128_000);
  for (const override of [{ GATEWAY_IMAGES: "yes" }, { GATEWAY_REASONING: "false " }, { GATEWAY_OUTPUT_TOKENS: "0" },
    { GATEWAY_OUTPUT_TOKENS: "200000" }, { GATEWAY_API: "custom" }, { GATEWAY_MODEL: "" }]) {
    assert.throws(() => gatewayConfiguration({ ...env, ...override }));
  }
  const gateway = createGateway(gatewayConfiguration({ ...env, GATEWAY_API: "completions", GATEWAY_REASONING: "false",
    GATEWAY_IMAGES: "false", GATEWAY_OUTPUT_TOKENS: "8192" }));
  const model = gateway.models.getModel(gateway.model.provider, gateway.model.modelId);
  assert.equal(model?.api, "openai-completions");
  assert.equal(model.reasoning, false);
  assert.deepEqual(model.input, ["text"]);
  assert.equal(model.maxTokens, 8192);
});

test("Responses transports a photo, effort, tools and stateless reasoning through the chat HTTP API", async (t) => {
  const calls: { url: string; headers: Headers; body: Record<string, any> }[] = [];
  const gateway = createGateway(settings, async (url, options) => {
    calls.push({ url: String(url), headers: new Headers(options?.headers), body: JSON.parse(String(options?.body)) });
    const output = calls.length === 1 ? [
      { type: "function_call", name: "search_previous_chats", id: "fc_previous", call_id: "call_lookup",
        status: "completed", arguments: JSON.stringify({ query: "pixel" }) },
    ] : [
      { type: "reasoning", id: "rs_1234", summary: [], encrypted_content: "private-provider-state" },
      { type: "message", id: "msg_1234", role: "assistant", content: [{ type: "output_text", text: "I see a pixel." }] },
    ];
    const events = [
      ...output.map((item, output_index) => ({ type: "response.output_item.done", item, output_index })),
      { type: "response.completed", response: { status: "completed", id: "resp_123", model: settings.modelId, output } },
    ];
    return new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""),
      { headers: { "content-type": "text/event-stream" } });
  });
  const session = await openPiSession(await scratch(t), gateway.models, gateway.model);
  const app = buildApp(3066, false, { session, ownerToken });
  t.after(() => app.close());
  session.resume();
  const base = "/api/conversations/" + session.conversationId;
  const post = (body: object) => app.inject({ url: base + "/turns", headers, method: "POST",
    payload: { text: "What do you see?", requestId: randomUUID(), ...body } });
  assert.deepEqual((await app.inject({ url: "/api/chat/capabilities", headers })).json(),
    { images: true, reasoning: true, web: false, files: true, artifacts: true, conversationControls: true, privateContext: true });
  assert.equal((await post({ image: { ...image, data: "invalid" } })).statusCode, 400);
  assert.equal((await post({ effort: "invalid" })).statusCode, 400);
  const sent = await post({ image, effort: "high" });
  assert.equal(sent.statusCode, 202, sent.body);
  async function history(count: number) {
    for (let i = 0; i < 100; i++) {
      const result = await app.inject({ url: base + "/messages", headers });
      assert.equal(result.statusCode, 200, result.body);
      const { messages } = result.json<Transcript>();
      if (messages.length >= count) return messages;
      await delay(15);
    }
    assert.fail("Reply did not finish");
  }
  const messages = await history(2);
  const first = calls[0]!;
  assert.match(first.url, /\/ai\/v1\/responses$/);
  assert.equal(first.headers.get("cf-aig-collect-log-payload"), "false");
  assert.equal(first.headers.get("cf-aig-gateway-id"), settings.gatewayId);
  assert.equal(first.body.store, false);
  assert.equal(first.body.reasoning.effort, "high");
  assert.equal(first.body.max_output_tokens, 32768);
  assert.ok(first.body.tools.some(({ name }: { name: string }) => name === "run_skill"));
  assert.ok(JSON.stringify(first.body.input).includes("data:image/png;base64," + image.data));
  assert.deepEqual(messages[0]?.image, image);
  assert.equal(messages[1]?.text, "I see a pixel.");
  assert.ok(!JSON.stringify(messages).includes("private-provider-state"));
  const next = await post({});
  assert.equal(next.statusCode, 202);
  await history(4);
  assert.equal(calls[1]?.body.reasoning.effort, "high");
  const replay = calls[1]?.body.input as { type: string; id?: string; call_id?: string; output?: string }[];
  const call = replay.find((item) => item.type === "function_call");
  assert.equal(call?.id, "fc_previous");
  assert.equal(call.call_id, "call_lookup");
  const result = replay.find((item) => item.type === "function_call_output");
  assert.equal(result?.call_id, "call_lookup");
  assert.match(JSON.stringify(result.output), /recentMatches/);
  assert.equal(calls[2]?.body.reasoning.effort, "medium");
  assert.match(JSON.stringify(calls[2]?.body.input), /private-provider-state/);
  const requestId = randomUUID();
  assert.equal((await post({ text: "Thanks!", requestId })).statusCode, 202);
  await history(6);
  assert.equal(calls[3]?.body.reasoning.effort, "low");
  assert.equal((await post({ requestId, effort: "high" })).statusCode, 202);
  assert.equal((await post({ text: "Debug this code" })).statusCode, 202);
  await history(8);
  assert.equal(calls[4]?.body.reasoning.effort, "high");
  const archive = await app.inject({ url: base + "/export", headers });
  assert.doesNotMatch(archive.body, /private-provider-state/);
  assert.match(archive.body, /I see a pixel/);
  const older = await app.inject({ url: base + "/messages?before=" + messages[1]?.id, headers });
  assert.deepEqual(older.json().messages, [messages[0]]);
  assert.equal((await app.inject({ url: base + "/messages?before=-1", headers })).statusCode, 400);
});

test("memories survive restart, stay owner-only and can be forgotten while chat recall excludes internal entries", async (t) => {
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const path = await scratch(t);
  const old = await openPiSession(path, models, model);
  old.resume();
  const url = "/api/chat/memories";
  const original = buildApp(3066, false, { session: old, ownerToken });
  const text = "Use a 24-hour clock.";
  try {
    const save = () => original.inject({ method: "POST", url, headers, payload: { text } });
    assert.equal((await save()).statusCode, 200);
    assert.equal((await save()).json().memories.length, 1);
    assert.equal((await original.inject({ method: "POST", url, headers, payload: { text: " " } })).statusCode, 400);
    faux.setResponses([fauxAssistantMessage("Use SQLite for portability."), fauxAssistantMessage("Updated."), fauxAssistantMessage("Juniper internal marker")]);
    await (await old.submit("Which storage engine for Juniper?", "old")).wait(BACKGROUND_CONTEXT);
    await (await old.submit("Correction, use Postgres. Confidential code CANARY-1234.", "edit")).wait(BACKGROUND_CONTEXT);
    await old.summarizeBriefing({
      status: "completed", date: "2026-12-26", requestedAt: "2026-12-26T12:00:00Z", timeZone: "UTC",
      conversationId: 99, requestId: randomUUID(), calendar: { status: "available", coverage: [], events: [], conflictIds: [] },
    }, new AbortController().signal);
  } finally {
    await original.close();
  }
  const session = await openPiSession(path, models, model);
  session.resume();
  const app = buildApp(3066, false, { session, ownerToken });
  t.after(() => app.close());
  const saved = (await app.inject({ url, headers })).json().memories[0];
  assert.equal(saved.text, text);
  assert.equal((await app.inject({ url, headers: { host } })).statusCode, 401);
  const thread = await session.getThread(await session.createThread("fresh"));
  assert.ok(thread);
  let prompt = "";
  let evidence = "";
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("search_previous_chats", { query: "Juniper" }), { stopReason: "toolUse" }),
    ({ messages }) => {
      prompt = getCurrentSystemPrompt(messages);
      evidence = JSON.stringify(messages.at(-1));
      return fauxAssistantMessage("SQLite.");
    },
  ]);
  await (await thread.submit("What did we decide about Juniper?", "new")).wait(BACKGROUND_CONTEXT);
  assert.ok(prompt.includes(text));
  assert.match(evidence, /SQLite for portability/);
  assert.ok(!evidence.includes(text));
  assert.match(evidence, /Correction, use Postgres/);
  assert.doesNotMatch(evidence, /internal marker|CANARY-1234/);
  const remove = { method: "DELETE" as const, url: url + "/" + saved.id };
  assert.equal((await app.inject({ ...remove, headers: { host, authorization: headers.authorization } })).statusCode, 403);
  assert.deepEqual((await app.inject({ ...remove, headers })).json(), { memories: [] });
  faux.setResponses([({ messages }) => {
    prompt = getCurrentSystemPrompt(messages);
    return fauxAssistantMessage("Done.");
  }]);
  await (await thread.submit("Again?", "after")).wait(BACKGROUND_CONTEXT);
  assert.ok(!prompt.includes(text));
});

test("two clients rejoin the same partial, stop only its submission, and receive a durable partial", { timeout: 20_000 }, async (t) => {
  const started = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const gateway = createGateway({ ...settings, modelId: "test/streaming", reasoning: true }, async (_, options) =>
    new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        started.resolve(controller);
        options?.signal?.addEventListener("abort", () => controller.error(new Error("cancelled")), { once: true });
      },
    }), { headers: { "content-type": "text/event-stream" } }));
  const session = await openPiSession(await scratch(t), gateway.models, gateway.model);
  const port = await freePort();
  const app = buildApp(port, false, { session, ownerToken });
  await app.listen({ host: "127.0.0.1", port });
  const controller = new AbortController();
  t.after(async () => { controller.abort(); await app.close(); });
  const origin = "http://127.0.0.1:" + port;
  const base = origin + "/api/conversations/" + session.conversationId;
  const auth = { authorization: headers.authorization, origin };
  async function stream(deltas: boolean) {
    const response = await fetch(base + "/events", { headers: { ...auth, "X-66-Deltas": deltas ? "1" : "0" },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]) });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffered = "";
    return async (name: string, match: (value: any) => boolean) => {
      for (;;) {
        const end = buffered.indexOf("\n\n");
        if (end < 0) {
          const { value, done } = await reader.read();
          assert.ok(!done);
          buffered += value;
          continue;
        }
        const frame = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        if (!frame.startsWith("event: " + name + "\n")) continue;
        const data = JSON.parse(frame.split("\ndata: ")[1]!);
        if (match(data)) return data;
      }
    };
  }
  const send = (path: string, body: object) => fetch(base + path, { method: "POST",
    headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) });
  const client = await stream(true);
  const response = await send("/turns", { text: "Explain", requestId: randomUUID() });
  const { submissionId } = await response.json();
  const output = await started.promise;
  function write(content: string) {
    output.enqueue(new TextEncoder().encode("data: " + JSON.stringify({
      id: "test", choices: [{ index: 0, delta: { content }, finish_reason: null }],
    }) + "\n\n"));
  }
  assert.equal((await client("progress", (data) => data.activeSubmissionId === submissionId)).effort, "medium");
  write("🌱");
  const first = await client("delta", () => true);
  assert.deepEqual(first, { offset: 0, text: "🌱" });
  write(" seedlings");
  assert.deepEqual(await client("delta", () => true), { offset: 2, text: " seedlings" });
  const second = await stream(false);
  assert.equal((await second("progress", (data) => data.partial === "🌱 seedlings")).effort, "medium");
  const exported = async (): Promise<ChatMessage[]> => {
    const response = await fetch(base + "/export", { headers: auth });
    assert.equal(response.status, 200);
    return (await response.json()).entries;
  };
  assert.deepEqual((await exported()).map(({ text }) => text), ["Explain"]);
  const searchPartial = async (): Promise<Transcript> =>
    (await fetch(base + "/search?q=seedlings", { headers: auth })).json();
  assert.deepEqual((await searchPartial()).messages, []);
  assert.equal((await send("/stop", { submissionId: submissionId + 1 })).status, 409);
  assert.equal((await send("/stop", { submissionId })).status, 200);
  await client("progress", (data) => data.stopped === true && data.status === "idle");
  await second("progress", (data) => data.stopped === true);
  const transcript: Transcript = await (await fetch(base + "/messages", { headers: auth })).json();
  assert.equal(transcript.messages.at(-1)?.text, "🌱 seedlings");
  assert.equal(transcript.messages.at(-1)?.incomplete, true);
  assert.equal(transcript.messages.at(-1)?.completion, "stopped");
  assert.partialDeepStrictEqual(session.chatStatus(), { outcome: "stopped", reason: "reply_stopped" });
  assert.deepEqual((await searchPartial()).messages, [transcript.messages.at(-1)]);
  assert.deepEqual((await exported()).at(-1), { kind: "pi.assistant", ...transcript.messages.at(-1) });
  assert.equal((await send("/stop", { submissionId })).status, 409);
});

test("a client joining mid-tool sees the calendar label and selected effort without tool arguments", { timeout: 15_000 }, async (t) => {
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const session = await openPiSession(await scratch(t), models, model, undefined, undefined, () => "UTC",
    { verify: async () => "unreachable" }, {}, undefined, async () => {
      started.resolve();
      await resume.promise;
      return { status: "available", events: [] };
    });
  const port = await freePort();
  const app = buildApp(port, false, { session, ownerToken });
  await app.listen({ host: "127.0.0.1", port });
  session.resume();
  const controller = new AbortController();
  t.after(async () => { resume.resolve(); controller.abort(); await app.close(); });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("read_personal_source", { source: "calendar", date: "2031-05-07" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("All clear."),
  ]);
  const turn = await session.submit("Check my calendar.", randomUUID());
  await started.promise;
  const response = await fetch("http://127.0.0.1:" + port + "/api/chat/events", {
    headers: { authorization: headers.authorization, "X-66-Deltas": "1" },
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
  });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let data = "";
  while (!data.includes("Checking your calendar")) {
    const chunk = await reader.read();
    assert.ok(!chunk.done);
    data += chunk.value;
  }
  assert.doesNotMatch(data, /2031-05-07/);
  if (session.capabilities.reasoning) assert.match(data, /"effort":"medium"/);
  resume.resolve();
  assert.equal((await turn.wait(BACKGROUND_CONTEXT)).status, "done");
});

test("a correction is recorded once while a slow tool runs and applied before synthesis", { timeout: 15_000 }, async (t) => {
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const session = await openPiSession(await scratch(t), models, model, undefined, undefined, () => "UTC",
    { verify: async () => "unreachable" }, {}, undefined, async () => {
      reading.resolve();
      await release.promise;
      return { status: "available", fixtures: ["Finch", "Lark", "Kite"] };
    });
  const app = buildApp(3066, false, { session, ownerToken });
  t.after(async () => { release.resolve(); await app.close(); });
  session.resume();
  const original = "Compare Finch, Lark and Kite.";
  const correction = "Drop Kite. Only compare warranty.";
  const final = "Finch has a two-year warranty and Lark has a one-year warranty.";
  let synthesis = 0;
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("read_personal_source", { source: "calendar" }), { stopReason: "toolUse" }),
    ({ messages }) => {
      synthesis++;
      assert.equal(messages.filter((message) => message.role === "user" && message.content === correction).length, 1);
      return fauxAssistantMessage(final);
    },
  ]);
  const turn = await session.submit(original, randomUUID());
  await reading.promise;
  const path = "/api/conversations/" + session.conversationId;
  const payload = { action: "steer", requestId: randomUUID(), targetSubmissionId: turn.id, text: correction };
  const steer = () => app.inject({ method: "POST", url: path + "/controls", headers, payload });
  const queued = await steer();
  assert.equal(queued.statusCode, 200, queued.body);
  assert.equal(queued.json().items[0].status, "queued");
  assert.deepEqual((await steer()).json(), queued.json());
  release.resolve();
  assert.equal((await turn.wait(BACKGROUND_CONTEXT)).status, "done");
  const applied = await steer();
  assert.equal(applied.json().items[0].status, "applied");
  assert.equal(synthesis, 1);
  const history = await app.inject({ url: path + "/messages", headers });
  assert.deepEqual(history.json().messages.map(({ text }: { text: string }) => text), [original, correction, final]);
  const late = await app.inject({ method: "POST", url: path + "/controls", headers,
    payload: { ...payload, text: "Also compare weight.", requestId: randomUUID() } });
  assert.equal(late.statusCode, 200, late.body);
  assert.equal(late.json().paused, true);
  assert.equal(late.json().items.at(-1).status, "queued");
  assert.equal(synthesis, 1);
});

test("a stopped queue survives reopen, can be edited or cancelled, and requires Resume", { timeout: 15_000 }, async (t) => {
  const path = await scratch(t);
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const reading = Promise.withResolvers<void>();
  const open = () => openPiSession(path, models, model, undefined, undefined, () => "UTC",
    { verify: async () => "unreachable" }, {}, undefined, async (_request, signal) => {
      reading.resolve();
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return null;
    });
  const first = await open();
  first.resume();
  const firstApp = buildApp(3066, false, { session: first, ownerToken });
  const a = randomUUID();
  const b = randomUUID();
  const control = (app: ReturnType<typeof buildApp>, body: object) =>
    app.inject({ method: "POST", url: "/api/chat/controls", headers, payload: body });
  const userTurns: string[] = [];
  try {
    faux.setResponses([fauxAssistantMessage(fauxToolCall("read_personal_source", { source: "calendar" }), { stopReason: "toolUse" })]);
    const slow = await first.submit("Check the calendar.", randomUUID());
    await reading.promise;
    assert.equal((await control(firstApp, { action: "queue", requestId: a, text: "Old text" })).statusCode, 200);
    assert.equal((await control(firstApp, { action: "queue", requestId: b, text: "Cancel this" })).statusCode, 200);
    assert.equal((await firstApp.inject({ method: "POST", url: "/api/chat/stop", headers, payload: { submissionId: slow.id } })).statusCode, 200);
    assert.equal((await slow.wait(BACKGROUND_CONTEXT)).status, "unanswered");
  } finally {
    await firstApp.close();
  }
  const second = await open();
  second.resume();
  const secondApp = buildApp(3066, false, { session: second, ownerToken });
  t.after(() => secondApp.close());
  faux.setResponses(Array.from({ length: 4 }, () => ({ messages }) => {
    const latest = messages.findLast((message) => message.role === "user");
    userTurns.push(String(latest?.content));
    return fauxAssistantMessage("Acknowledged.");
  }));
  const edited = await control(secondApp, { action: "edit", requestId: a, text: "Updated follow-up" });
  assert.equal(edited.statusCode, 200, edited.body);
  assert.equal(edited.json().paused, true);
  assert.equal((await control(secondApp, { action: "cancel", requestId: b })).json().items.find((item: { requestId: string }) => item.requestId === b).status,
    "cancelled");
  await (await second.submit("Independent turn", randomUUID())).wait(BACKGROUND_CONTEXT);
  assert.deepEqual(userTurns, ["Independent turn"]);
  const resumed = await control(secondApp, { action: "resume" });
  assert.equal(resumed.statusCode, 200, resumed.body);
  assert.equal(resumed.json().items.find((item: { requestId: string }) => item.requestId === a).status, "sent");
  await control(secondApp, { action: "resume" });
  for (let i = 0; i < 100 && userTurns.length < 2; i++) await delay(10);
  assert.deepEqual(userTurns, ["Independent turn", "Updated follow-up"]);
});

test("continuing a capped reply removes a repeated prefix and revisions retain the original path", { timeout: 15_000 }, async (t) => {
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const session = await openPiSession(await scratch(t), models, model);
  const app = buildApp(3066, false, { session, ownerToken });
  t.after(() => app.close());
  session.resume();

  const prefix = "1. What are your priorities?\n2. How do you get feedback?\n3. How do you handle disagreement?\n4. What are your goals?\n5. What did you learn?";
  const suffix = "6. What inspires you?\n7. Who helped you?\n8. What surprised you?\n9. What changed?\n10. What comes next?";
  faux.setResponses([
    fauxAssistantMessage(prefix, { stopReason: "length" }),
    fauxAssistantMessage(prefix + "\n" + suffix),
    fauxAssistantMessage("Regenerated interview questions."),
    fauxAssistantMessage("Updated scope received."),
  ]);
  const read = async (id: number, minimum: number) => {
    for (let i = 0; i < 100; i++) {
      const path = "/api/conversations/" + id + "/messages";
      const response = await app.inject({ url: path, headers });
      assert.equal(response.statusCode, 200, response.body);
      const messages = response.json<Transcript>().messages;
      if (messages.length >= minimum) return messages;
      await delay(10);
    }
    assert.fail("Conversation did not reach expected length");
  };
  const turn = await session.submit("List ten distinct interview questions.", randomUUID());
  await turn.wait(BACKGROUND_CONTEXT);
  const [prompt, partial] = await read(session.conversationId, 2);
  assert.ok(prompt && partial);
  assert.equal(partial.completion, "length");
  const revision = (action: string, entryId: number, requestId: string, text?: string) => app.inject({
    method: "POST", url: "/api/chat/revisions", headers, payload: { action, entryId, requestId, ...(text && { text }) },
  });
  const continuationId = randomUUID();
  const continued = await revision("continue", partial.id, continuationId);
  assert.equal(continued.statusCode, 202, continued.body);
  const original = await read(session.conversationId, 3);
  assert.equal(original[2]?.text, suffix);
  assert.equal(original[2]?.continuationOf, partial.id);
  assert.deepEqual((await revision("continue", partial.id, continuationId)).json(), continued.json());
  const regenerated = await revision("regenerate", partial.id, randomUUID());
  assert.equal(regenerated.statusCode, 202, regenerated.body);
  const fresh = await read(regenerated.json().conversationId, 2);
  assert.deepEqual(fresh.map(({ text }) => text), [prompt.text, "Regenerated interview questions."]);
  const editId = randomUUID();
  const edited = await revision("edit", prompt.id, editId, "List four engineering questions.");
  assert.equal(edited.statusCode, 202, edited.body);
  assert.deepEqual((await revision("edit", prompt.id, editId, "List four engineering questions.")).json(), edited.json());
  assert.equal((await revision("edit", prompt.id, editId, "Different request.")).statusCode, 409);
  assert.deepEqual((await read(edited.json().conversationId, 2)).map(({ text }) => text),
    ["List four engineering questions.", "Updated scope received."]);
  const branched = await revision("branch", partial.id, randomUUID());
  assert.equal(branched.statusCode, 202, branched.body);
  assert.deepEqual(await read(branched.json().conversationId, 2), [prompt, partial]);
  assert.deepEqual(await read(session.conversationId, 3), original);
});

test("search opens old visible matches in context and default export excludes raw entries", { timeout: 30_000 }, async (t) => {
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const session = await openPiSession(await scratch(t), models, model, undefined, undefined, () => "UTC",
    { verify: async () => "unreachable" }, {}, undefined, async () => ({ secret: "RAW-TOOL-PAYLOAD" }));
  const app = buildApp(3066, false, { session, ownerToken });
  t.after(() => app.close());
  session.resume();
  await session.saveOwnerProfile("Private sentinel MOSS-521.");
  const replies = [];
  for (let index = 1; index <= 100; index++) {
    if (index === 1) replies.push(fauxAssistantMessage(
      fauxToolCall("read_personal_source", { source: "calendar" }), { stopReason: "toolUse" }));
    replies.push(fauxAssistantMessage(index === 6 ? "Sable approved" : `Response ${index}`));
  }
  faux.setResponses(replies);
  for (let index = 1; index <= 100; index++) {
    await (await session.submit(`Question ${index}`, randomUUID())).wait(BACKGROUND_CONTEXT);
  }
  const base = "/api/chat";
  const found = await app.inject({ url: base + "/search?q=Sable%20approved", headers });
  assert.equal(found.statusCode, 200, found.body);
  const [message] = found.json<Transcript>().messages;
  assert.ok(message);
  const around = await app.inject({ url: base + "/messages?around=" + message.id, headers });
  assert.equal(around.statusCode, 200, around.body);
  const window = around.json<Transcript>();
  const index = window.messages.findIndex(({ id }) => id === message.id);
  assert.equal(window.messages[index - 1]?.text, "Question 6");
  assert.equal(window.messages[index + 1]?.text, "Question 7");
  assert.equal(window.later, true);
  const archive = await app.inject({ url: base + "/archive", headers });
  assert.match(archive.body, /RAW-TOOL-PAYLOAD/);
  const visible = await app.inject({ url: base + "/export", headers });
  assert.equal(visible.json().entries.length, 200);
  assert.match(visible.body, /Sable approved/);
  assert.doesNotMatch(visible.body, /MOSS-521|RAW-TOOL-PAYLOAD|pi\.tool|pi\.system/);
});

test("a continuation beyond its marker's page agrees across live, history, search and export", { timeout: 15_000 }, async (t) => {
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const prefix = "1. Prepare the soil.\n2. Sow the seeds.";
  const suffix = "3. Water the seedlings.";
  faux.setResponses([
    fauxAssistantMessage(prefix, { stopReason: "length" }),
    async () => {
      started.resolve();
      await finish.promise;
      return fauxAssistantMessage(prefix + "\n" + suffix);
    },
  ]);

  const session = await openPiSession(await scratch(t), models, model);
  const port = await freePort();
  const app = buildApp(port, false, { session, ownerToken });
  t.after(async () => {
    finish.resolve();
    await app.close();
  });
  const origin = await app.listen({ host: "127.0.0.1", port });
  session.resume();
  const base = "/api/conversations/" + session.conversationId;
  const auth = { authorization: headers.authorization, origin };
  const requestHeaders = { ...auth, host: new URL(origin).host };
  const get = (path: string) => app.inject({ url: base + path, headers: requestHeaders });
  const revise = (entryId: number) => app.inject({ method: "POST", url: base + "/revisions",
    headers: requestHeaders, payload: { action: "continue", entryId, requestId: randomUUID() } });

  const turn = await session.submit("Explain how to plant a garden.", randomUUID());
  const result = await turn.wait(BACKGROUND_CONTEXT);
  assert.equal(result.status, "done");
  assert.ok(result.answer);
  assert.equal((await revise(result.answer)).statusCode, 202);
  await started.promise;
  const marker = (await session.messages()).entries.find(ChatContinuation.is);
  assert.ok(marker);
  assert.equal((await get("/messages?around=" + marker.id)).statusCode, 404);
  assert.equal((await revise(marker.id)).statusCode, 404);

  for (let index = 0; index < 101; index++) {
    await session.publishWatchAlert(session.conversationId, {
      id: randomUUID(), text: "Watch update", url: "https://example.com/", createdAt: new Date().toISOString(),
    });
  }
  finish.resolve();

  let reply: ChatMessage | undefined;
  for (let attempt = 0; attempt < 100; attempt++) {
    const page = await session.transcript.page();
    reply = page.messages.at(-1);
    if (reply?.continuationOf !== undefined) break;
    await delay(10);
  }
  assert.ok(reply);
  assert.deepEqual(reply, { id: reply.id, role: "assistant", text: suffix, incomplete: false, continuationOf: result.answer });
  const history = await get("/messages");
  assert.equal(history.statusCode, 200);
  assert.deepEqual(history.json<Transcript>().messages.at(-1), reply);
  assert.equal(history.json<Transcript>().earlier, true);
  const around = (await get("/messages?around=" + reply.id)).json<Transcript>();
  assert.deepEqual(around.messages.at(-1), reply);
  assert.deepEqual((await get("/search?q=seedlings")).json<Transcript>().messages, [reply]);
  const visible = (await get("/export")).json<{ entries: ChatMessage[] }>();
  assert.deepEqual(visible.entries.at(-1), { kind: "pi.assistant", ...reply });
  assert.equal((await revise(reply.id)).statusCode, 409);

  const response = await fetch(origin + base + "/events", { headers: auth, signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  let events = "";
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    events += chunk;
    if (events.includes("\n\n")) break;
  }
  const frame = events.split("\n\n", 1)[0] ?? "";
  const event = "event: transcript\ndata: ";
  assert.ok(frame.startsWith(event));
  const live: Transcript = JSON.parse(frame.slice(event.length));
  assert.deepEqual(live.messages.at(-1), reply);
  assert.equal(live.earlier, true);
});
