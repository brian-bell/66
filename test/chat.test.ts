import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { freePort } from "./fixtures/free-port.ts";

async function events(url: string, headers: HeadersInit, path = "/api/chat") {
  const response = await fetch(url + path + "/events", { headers, signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return {
    cancel: () => reader.cancel(),
    async until<T>(name: string, match: (data: T) => boolean) {
      for (;;) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const prefix = `event: ${name}\ndata: `;
          if (frame.startsWith(prefix)) {
            const data: T = JSON.parse(frame.slice(prefix.length));
            if (match(data)) return data;
          }
          continue;
        }
        const { value, done } = await reader.read();
        assert.ok(!done, `Stream closed before ${name}`);
        buffer += value;
      }
    },
  };
}

type Transcript = { messages: { text: string; incomplete: boolean }[] };
type Progress = { status: string; partial: string };

test("chat streams through the gateway adapter and recovers after a process kill", { timeout: 25_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-chat-"));
  const path = join(directory, "pi.sqlite");
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const auth = { authorization: "Bearer synthetic-owner-token" };
  const children = new Set<ReturnType<typeof spawn>>();
  const questions: string[] = [];

  t.after(async () => {
    await Promise.all([...children].map(async (child) => {
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    }));
    await rm(directory, { recursive: true, force: true });
  });

  async function start(hold: boolean) {
    const child = spawn(process.execPath, ["test/fixtures/chat-worker.ts", path, String(port), String(hold), "", "", "status"], {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    children.add(child);
    child.on("exit", () => children.delete(child));
    child.on("message", (value: { question?: string }) => {
      if (value.question) questions.push(value.question);
    });
    await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(5_000) }).then(([value]) => assert.deepEqual(value, { ready: true })),
      once(child, "exit").then(([code]) => assert.fail(`Worker exited before listening with code ${code}`)),
    ]);
    return child;
  }

  function submit(text: string, requestId = randomUUID(), origin: string | undefined = url, headers = auth, path = "/api/chat") {
    return fetch(url + path, {
      method: "POST",
      headers: { ...headers, ...(origin ? { origin } : {}), "content-type": "application/json" },
      body: JSON.stringify({ text, requestId }),
    });
  }

  const worker = await start(true);
  const unauthorized = await fetch(url + "/api/chat", { method: "HEAD" });
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("www-authenticate"), 'Bearer realm="66"');
  assert.equal((await fetch(url + "/api/chat", {
    method: "HEAD",
    headers: { authorization: "Basic " + Buffer.from("owner:synthetic-owner-token").toString("base64") },
  })).status, 401);
  assert.equal((await fetch(url + "/api/chat/events")).status, 401);
  assert.equal((await fetch(url + "/api/chat/export")).status, 401);
  assert.equal((await submit("Invalid origin", randomUUID(), "http://example.test")).status, 403);
  assert.equal((await submit("Invalid origin", randomUUID(), "")).status, 403);
  assert.equal((await submit("   ")).status, 400);

  const first = await events(url, auth);
  await first.until<Transcript>("transcript", (data) => data.messages.length === 0);
  const firstId = randomUUID();
  const response = await submit("First question", firstId);
  assert.equal(response.status, 202);
  const firstSubmission = await response.json();
  await first.until<Transcript>("transcript", (data) =>
    data.messages.some((message) => message.text === "Completed reply" && !message.incomplete));

  const interruptedId = randomUUID();
  const second = await submit("Second question", interruptedId);
  assert.equal(second.status, 202);
  const secondSubmission = await second.json();
  await first.until<Progress>("progress", (data) => data.status === "running" && data.partial === "Partial reply");
  assert.equal((await submit("Another turn during streaming")).status, 409);
  const reconnect = await events(url, auth);
  await reconnect.until<Transcript>("transcript", (data) => data.messages.some((message) => message.text === "Second question"));
  await reconnect.until<Progress>("progress", (data) => data.partial === "Partial reply");
  await reconnect.cancel();

  const createId = randomUUID();
  function createThread(origin = url) {
    return fetch(url + "/api/conversations", {
      method: "POST",
      headers: { ...auth, origin, "content-type": "application/json" },
      body: JSON.stringify({ requestId: createId }),
    });
  }
  assert.equal((await createThread("http://example.test")).status, 403);
  assert.equal((await fetch(url + "/api/conversations")).status, 401);
  const [created, duplicate] = await Promise.all([createThread(), createThread()]);
  assert.equal(created.status, 201);
  assert.equal(duplicate.status, 201);
  const thread: { id: number } = await created.json();
  assert.deepEqual(await duplicate.json(), thread);
  const threadPath = `/api/conversations/${thread.id}`;
  assert.equal(created.headers.get("location"), threadPath);
  for (const suffix of ["", "/events", "/export"]) {
    assert.equal((await fetch(url + threadPath + suffix)).status, 401);
    assert.equal((await fetch(url + "/api/conversations/0" + suffix, { headers: auth })).status, 404);
    assert.equal((await fetch(url + "/api/conversations/9007199254740991" + suffix, { headers: auth })).status, 404);
  }
  const separate = await events(url, auth, threadPath);
  await separate.until<Transcript>("transcript", (data) => data.messages.length === 0);
  const scoped = await submit("Separate conversation", firstId, url, auth, threadPath + "/turns");
  assert.equal(scoped.status, 202);
  assert.notDeepEqual(await scoped.json(), firstSubmission);
  const separateTranscript = await separate.until<Transcript>("transcript", (data) => data.messages.length === 2);
  assert.deepEqual(separateTranscript.messages.map((message) => message.text), ["Separate conversation", "Completed reply"]);
  await separate.cancel();

  // Let Pi's deferred progress commit reach SQLite before killing the writer.
  await setTimeout(1_200);
  const before = await (await fetch(url + "/api/chat/export", { headers: auth })).json();
  const killed = once(worker, "exit");
  worker.kill("SIGKILL");
  assert.deepEqual(await killed, [null, "SIGKILL"]);

  const restarted = await start(false);
  const recovered = await events(url, auth);
  const transcript = await recovered.until<Transcript>("transcript", (data) =>
    data.messages.some((message) => message.text === "Partial reply" && message.incomplete));
  assert.deepEqual(transcript.messages.map((message) => message.text), [
    "First question", "Completed reply", "Second question", "Partial reply",
  ]);
  await recovered.until<Progress>("progress", (data) => data.status === "interrupted" && data.partial === "");
  const status = await fetch(`http://localhost:${port}/api/status/v1`, { headers: {
    authorization: "Bearer synthetic-status-token",
  } });
  assert.equal(status.status, 200);
  const { outcome, reason } = (await status.json()).functions.chat;
  assert.deepEqual({ outcome, reason }, { outcome: "failed", reason: "reply_failed" });
  assert.deepEqual(await (await submit("First question", firstId)).json(), firstSubmission);
  assert.deepEqual(await (await submit("Second question", interruptedId)).json(), secondSubmission);
  const after = await (await fetch(url + "/api/chat/export", { headers: auth })).json();
  assert.equal(after.conversationId, before.conversationId);
  assert.equal(after.entries.filter((entry: { kind: string }) => entry.kind === "pi.user").length, 2);
  assert.deepEqual(questions, ["First question", "Second question", "Separate conversation"]);
  assert.deepEqual(await (await createThread()).json(), thread);
  const list = await (await fetch(url + "/api/conversations", { headers: auth })).json();
  assert.equal(list.rootId, before.conversationId);
  assert.deepEqual(list.conversations, [
    { id: thread.id, title: "Separate conversation", isRoot: false },
    { id: before.conversationId, title: "Conversation", isRoot: true },
  ]);
  const restoredThread = await (await fetch(url + threadPath + "/export", { headers: auth })).json();
  assert.equal(restoredThread.conversationId, thread.id);
  assert.equal(restoredThread.entries.filter((entry: { kind: string }) => entry.kind === "pi.user").length, 1);

  assert.equal((await submit("Continue after restart")).status, 202);
  await recovered.until<Transcript>("transcript", (data) =>
    data.messages.at(-1)?.text === "Completed reply" && data.messages.length === 6);
  await recovered.until<Progress>("progress", (data) => data.status === "idle");

  const stopped = once(restarted, "exit");
  restarted.kill("SIGTERM");
  assert.deepEqual(await stopped, [0, null]);
  await recovered.cancel();
});
