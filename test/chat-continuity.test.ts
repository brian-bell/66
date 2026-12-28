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
import { gatewayConfiguration } from "../src/gateway-configuration.ts";
import { createGateway } from "../src/gateway.ts";
import { openPiSession } from "../src/pi-session.ts";
import type { Transcript } from "../shared/contracts/chat.ts";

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
    { images: true, reasoning: true, web: false });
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
  const { freePort } = await import("./fixtures/free-port.ts");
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
  assert.equal((await send("/stop", { submissionId: submissionId + 1 })).status, 409);
  assert.equal((await send("/stop", { submissionId })).status, 200);
  await client("progress", (data) => data.stopped === true && data.status === "idle");
  await second("progress", (data) => data.stopped === true);
  const transcript: Transcript = await (await fetch(base + "/messages", { headers: auth })).json();
  assert.equal(transcript.messages.at(-1)?.text, "🌱 seedlings");
  assert.equal(transcript.messages.at(-1)?.incomplete, true);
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
  const { freePort } = await import("./fixtures/free-port.ts");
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
