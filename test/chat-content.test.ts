import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type Transcript, type TurnAccepted } from "../shared/contracts/chat.ts";
import type { ChatArtifact } from "../shared/contracts/chat-artifacts.ts";
import { maxChatFileText, type UploadedChatFile } from "../shared/contracts/chat-files.ts";
import { buildApp } from "../src/app.ts";
import { openPiSession } from "../src/pi-session.ts";

const host = "127.0.0.1:3066";
const ownerToken = "synthetic-owner";
const headers = { host, authorization: `Bearer ${ownerToken}`, origin: `http://${host}` };
const firstTurn = "/api/conversations/first-turn";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "66-chat-content-"));
  const faux = fauxProvider({ models: [{ id: "test", input: ["text", "image"] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = { provider: faux.getModel().provider, modelId: faux.getModel().id };
  const seen: string[] = [];
  const destinations: string[] = [];
  const evidence = {
    calendar: { url: "https://calendar.example/demo", title: "Demo at 9:40" },
    gmail: { url: "https://mail.example/jo", excerpt: "Jo says the demo uses staging." },
    github: { url: "https://github.example/repo/7", title: "PR #7 fixes staging login" },
  };
  async function start() {
    const session = await openPiSession(join(dir, "pi.sqlite"), models, model, undefined, undefined, undefined,
      undefined, {}, undefined, ({ source }) => {
        destinations.push(source);
        return Promise.resolve({ status: "available", source, ...evidence[source as keyof typeof evidence] });
      });
    const app = buildApp(3066, false, { session, ownerToken });
    session.resume();
    return app;
  }
  let app = await start();
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    faux, seen, evidence, destinations,
    get app() { return app; },
    async restart() { await app.close(); app = await start(); },
    post(url: string, payload: object) { return app.inject({ method: "POST", url, headers, payload }); },
    get(url: string) { return app.inject({ url, headers }); },
    async messages(id: number, count: number) {
      for (let retry = 0; retry < 100; retry++) {
        const response = await app.inject({ url: `/api/conversations/${id}/messages`, headers });
        assert.equal(response.statusCode, 200);
        const { messages } = response.json<Transcript>();
        if (messages.length >= count) return messages;
        await delay(20);
      }
      assert.fail("Chat did not finish");
    },
  };
}

function makePdf() {
  const stream = (text: string) => {
    const body = `BT /F1 14 Tf 20 100 Td (${text}) Tj ET\n`;
    return `<< /Length ${body.length} >>\nstream\n${body}endstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream("Omitted PDF page one"), stream("Reviewed PDF page two"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  return Buffer.from(pdf + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

test("file previews bind exact model input, hide extracted bytes from transcript, and survive until deletion", async (t) => {
  const f = await fixture(t);
  const url = "/api/chat/files";
  const data = (value: string | Buffer) => Buffer.from(value).toString("base64");
  const upload = (name: string, mimeType: string, value: string | Buffer, pages?: number[]) =>
    f.post(url, { name, mimeType, data: data(value), pages });
  const observed = (context: { messages: unknown[] }) => {
    f.seen.push(JSON.stringify(context.messages));
    return fauxAssistantMessage("I reviewed the selected material.");
  };
  f.faux.setResponses([observed, observed]);
  const text = await upload("notes.txt", "text/plain", "PRIVATE-ATTACHMENT " + "a".repeat(maxChatFileText));
  assert.equal(text.statusCode, 201, text.body);
  const notes = text.json<UploadedChatFile>();
  assert.equal(notes.preview.kind, "text");
  assert.equal(notes.preview.text.length, maxChatFileText);
  assert.equal(notes.preview.truncated, true);
  const pdf = await upload("pages.pdf", "application/pdf", makePdf(), [2]);
  assert.equal(pdf.statusCode, 201, pdf.body);
  const pages = pdf.json<UploadedChatFile>();
  assert.deepEqual(pages.preview, { kind: "text", text: "[Page 2]\nReviewed PDF page two", pages: [2], pageCount: 2, truncated: true });
  assert.equal((await upload("pages.pdf", "application/pdf", makePdf(), [3])).statusCode, 422);
  const docx = await upload("brief.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    await readFile(new URL("./fixtures/chat-file.docx", import.meta.url)));
  assert.equal(docx.statusCode, 201, docx.body);
  assert.deepEqual(docx.json<UploadedChatFile>().preview, { kind: "text", text: "DOCX fixture & second run\nNext paragraph", truncated: false });
  assert.equal((await upload("bad.exe", "application/octet-stream", "other")).statusCode, 400);
  assert.equal((await upload("bad.txt", "text/plain", Buffer.from([0xff, 0]))).statusCode, 422);
  assert.equal((await upload("fried.pdf", "application/pdf", "%PDF-missing")).statusCode, 422);

  const requestId = randomUUID();
  const parts = { version: 1, items: [notes, pages].map(({ id }) => ({ type: "file", id })) };
  const sent = await f.post(firstTurn, { text: "Compare these notes", requestId, parts });
  assert.equal(sent.statusCode, 202, sent.body);
  const accepted = sent.json<TurnAccepted & { conversationId: number }>();
  const repeated = await f.post(firstTurn, { text: "Compare these notes", requestId, parts });
  assert.deepEqual(repeated.json(), accepted);
  const messages = await f.messages(accepted.conversationId, 2);
  assert.equal(messages[0]?.text, "Compare these notes");
  assert.deepEqual(messages[0]?.parts?.items.map(({ id }) => id), [notes.id, pages.id]);
  assert.doesNotMatch(JSON.stringify(messages), /PRIVATE-ATTACHMENT|Reviewed PDF page two/);
  assert.match(f.seen[0]!, /PRIVATE-ATTACHMENT/);
  assert.match(f.seen[0]!, /Reviewed PDF page two/);
  assert.doesNotMatch(f.seen[0]!, /Omitted PDF page one|66:file-parts/);
  const download = url + "/" + pages.id;
  assert.equal((await f.app.inject({ url: download, headers: { host } })).statusCode, 401);
  assert.deepEqual((await f.get(download)).rawPayload, makePdf());

  await f.restart();
  assert.equal((await f.get(download)).statusCode, 200);
  for (const { id } of [pages, notes]) assert.equal((await f.app.inject({ method: "DELETE", url: url + "/" + id, headers })).statusCode, 204);
  await f.restart();
  assert.equal((await f.get(download)).statusCode, 404);
  const retry = await f.post(firstTurn, { text: "Compare these notes", requestId, parts });
  assert.deepEqual(retry.json(), accepted);
  assert.equal((await f.post(`/api/conversations/${accepted.conversationId}/turns`, { text: "Check again", requestId: randomUUID(), parts })).statusCode, 422);
  assert.equal((await f.post(`/api/conversations/${accepted.conversationId}/turns`, { text: "Check again", requestId: randomUUID() })).statusCode, 202);
  await f.messages(accepted.conversationId, 4);
  assert.equal(f.seen.length, 2);
  assert.doesNotMatch(f.seen[1]!, /PRIVATE-ATTACHMENT|Reviewed PDF page two|66:file-parts/);
});

test("decision keeps evidence in the reply and a revisioned draft in a local output", async (t) => {
  const f = await fixture(t);
  const call = (name: string, args: Record<string, string>) =>
    fauxAssistantMessage(fauxToolCall(name, args, { id: randomUUID() }), { stopReason: "toolUse" });
  f.faux.setResponses([
    call("read_personal_source", { source: "calendar" }),
    call("read_personal_source", { source: "gmail" }),
    call("read_personal_source", { source: "github" }),
    (context) => {
      const payload = JSON.stringify(context.messages);
      for (const source of Object.values(f.evidence)) assert.ok(payload.includes(source.url));
      return call("save_local_output", { kind: "draft", title: "Reply to Jo", text: "I’ll check staging before the demo." });
    },
    fauxAssistantMessage("Review [PR #7](https://github.example/repo/7) and check staging before the [9:40 demo](https://calendar.example/demo). [Jo confirmed staging](https://mail.example/jo)."),
  ]);
  const sent = await f.post(firstTurn, { text: "What should I do before my demo? Draft a quick reply to Jo.", requestId: randomUUID() });
  assert.equal(sent.statusCode, 202, sent.body);
  const { conversationId } = sent.json<TurnAccepted & { conversationId: number }>();
  const messages = await f.messages(conversationId, 2);
  assert.deepEqual(f.destinations, ["calendar", "gmail", "github"]);
  for (const source of Object.values(f.evidence)) assert.ok(messages[1]?.text.includes(source.url));
  const list = `/api/conversations/${conversationId}/artifacts`;
  const { artifacts } = (await f.get(list)).json<{ artifacts: ChatArtifact[] }>();
  assert.equal(artifacts.length, 1);
  const draft = artifacts[0]!;
  assert.equal(draft.sourceTurnId, messages[0]?.id);
  assert.equal(draft.current.text, "I’ll check staging before the demo.");
  const path = list + "/" + draft.id;
  const request = { baseRevision: 1, text: "I’ll check staging by 9:30.", requestId: randomUUID() };
  const saved = await f.post(path, request);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().current.revision, 2);
  assert.deepEqual((await f.post(path, request)).json(), saved.json());
  assert.equal((await f.post(path, { ...request, text: "A stale edit", requestId: randomUUID() })).statusCode, 409);
  await f.restart();
  const history = (await f.get(path)).json<ChatArtifact>();
  assert.deepEqual(history.revisions.map(({ text }) => text), ["I’ll check staging by 9:30.", "I’ll check staging before the demo."]);
  const undone = await f.post(path, { baseRevision: 2, undoRevision: 1, requestId: randomUUID() });
  assert.equal(undone.statusCode, 200, undone.body);
  assert.equal(undone.json().current.revision, 3);
  assert.deepEqual(await f.messages(conversationId, 2), messages);
  assert.equal((await f.get("/api/conversations/1/artifacts/" + draft.id)).statusCode, 404);
  assert.equal((await f.app.inject({ url: path, headers: { host } })).statusCode, 401);
});
