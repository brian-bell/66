import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { join } from "node:path";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { buildApp } from "../src/app.ts";
import { openPiSession } from "../src/pi-session.ts";
import { openModelUsage } from "../src/model-usage.ts";
import { openBriefings } from "../src/briefings.ts";
import { openWatches } from "../src/watches.ts";
import { statusSample } from "../src/status.ts";

const origin = new URL("https://status.example.test");
const ownerToken = "disposable-owner-token";
const token = "disposable-separate-status-token-00000000000";
const endpoint = "/api/status/v1";

async function fixture(t: { after: (close: () => Promise<void>) => void }, enable: boolean) {
  const directory = await mkdtemp(join(tmpdir(), "66-status-"));
  const models = createModels();
  const faux = fauxProvider({ tokensPerSecond: 0 });
  models.setProvider(faux.provider);
  const pi = join(directory, "pi.sqlite");
  const host = `${pi}.host.sqlite`;
  const session = await openPiSession(pi, models,
    { provider: faux.provider.id, modelId: faux.getModel().id });
  const noProvider = async (): Promise<never> => assert.fail("Status polling called a provider");
  const modelUsage = openModelUsage(host);
  const briefings = openBriefings({ path: host, keyPath: join(directory, "google.key"), redirectUri: origin.origin, fetch: noProvider });
  const watches = openWatches({ path: host, publish: noProvider, readPullRequest: noProvider, readPage: noProvider });
  const app = buildApp(3066, false, { session, ownerToken, modelUsage, briefings, watches,
    closeUsage: async () => modelUsage.close(),
    ...(enable && { status: { token, revision: "a".repeat(40), modelId: faux.getModel().id } }),
  }, origin);
  t.after(async () => { try { await app.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  return { app, session, faux, modelUsage, host, pi };
}

test("status accepts only its scoped bearer on the exact originless GET", async (t) => {
  const { app } = await fixture(t, true);
  const headers = (bearer?: string) => ({ host: origin.host, ...(bearer && { authorization: `Bearer ${bearer}` }) });
  const good = await app.inject({ url: endpoint, headers: headers(token) });
  assert.equal(good.statusCode, 200);
  assert.equal(good.headers["cache-control"], "no-store");
  const body = good.json();
  assert.deepEqual(Object.keys(body).sort(), ["functions", "revision", "schemaVersion", "service", "snapshotAt"]);
  assert.equal(body.schemaVersion, 1);
  assert.equal(body.revision, "a".repeat(40));
  assert.equal(body.service, "ready");
  assert.ok(Number.isFinite(Date.parse(body.snapshotAt)));
  assert.deepEqual(Object.keys(body.functions).sort(), ["chat", "deepResearch", "models", "routines", "watches"]);
  for (const name of ["chat", "models", "deepResearch"]) {
    assert.deepEqual(Object.keys(body.functions[name]).sort(), ["evidenceAt", "outcome", "reason"]);
  }
  for (const name of ["routines", "watches"]) {
    assert.deepEqual(Object.keys(body.functions[name]).sort(), ["evidenceAt", "nextDueAt", "outcome", "reason"]);
  }
  for (const bearer of [undefined, "wrong", ownerToken]) {
    assert.equal((await app.inject({ url: endpoint, headers: headers(bearer) })).statusCode, 401);
  }
  for (const method of ["HEAD", "POST", "OPTIONS"] as const) {
    assert.equal((await app.inject({ url: endpoint, method, headers: headers(token) })).statusCode, 404);
  }
  assert.equal((await app.inject({ url: `${endpoint}?other=true`, headers: headers(token) })).statusCode, 404);
  assert.equal((await app.inject({ url: endpoint, headers: { ...headers(token), origin: origin.origin } })).statusCode, 403);
  assert.equal((await app.inject({ url: endpoint, headers: { ...headers(token), host: "wrong.example.test" } })).statusCode, 400);
  assert.equal((await app.inject({ url: endpoint, headers: { ...headers(token), host: "127.0.0.1:3066" } })).statusCode, 404);
  assert.equal((await app.inject({ url: "/api/settings/profile", headers: headers(token) })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/settings/profile", headers: { ...headers(token), origin: origin.origin },
    payload: { profile: "must not be saved" } })).statusCode, 401);
  const owner = await app.inject({ url: "/api/settings/profile", headers: headers(ownerToken) });
  assert.equal(owner.statusCode, 200);
  assert.deepEqual(owner.json(), { profile: "" });
  const { app: disabled } = await fixture(t, false);
  assert.equal((await disabled.inject({ url: endpoint, headers: headers(token) })).statusCode, 404);
});


test("status reads passive saved chat and model outcomes without writes or content", { timeout: 5_000 }, async (t) => {
  const { app, session, faux, modelUsage, host, pi } = await fixture(t, true);
  const headers = { host: origin.host, authorization: `Bearer ${token}` };
  const revision = "a".repeat(40);
  async function snapshot() {
    const result = await app.inject({ url: endpoint, headers });
    assert.equal(result.statusCode, 200);
    const body = result.json();
    assert.equal(statusSample(body, revision), true);
    assert.doesNotMatch(result.body, /private|fixture-model|synthetic error/);
    return body.functions;
  }
  async function chatOutcome(outcome: string) {
    const signal = AbortSignal.timeout(2000);
    while (session.chatStatus().outcome !== outcome) await setImmediate(undefined, { signal });
  }
  const empty = await snapshot();
  assert.equal(empty.chat.reason, "no_runs");
  assert.equal(empty.models.reason, "no_runs");
  assert.equal(empty.routines.reason, "no_schedule");
  assert.equal(empty.deepResearch.reason, "search_unavailable");
  assert.equal(empty.watches.reason, "no_active_watches");
  faux.setResponses([fauxAssistantMessage("private reply"),
    fauxAssistantMessage("synthetic error", { stopReason: "error", errorMessage: "synthetic error" }),
    fauxAssistantMessage("private temporary reply")]);
  const first = await session.submit("private message", "saved-success");
  assert.equal((await first.wait(BACKGROUND_CONTEXT)).status, "done");
  await chatOutcome("success");
  assert.equal((await snapshot()).chat.reason, "reply_completed");
  const second = await session.submit("private follow-up", "saved-error");
  assert.equal((await second.wait(BACKGROUND_CONTEXT)).status, "unanswered");
  await chatOutcome("failed");
  const id = await session.createThread("temporary", { mode: "temporary" });
  const thread = (await session.getThread(id))!;
  const temporary = await thread.submit("private temporary message", "temporary-turn");
  assert.equal((await temporary.wait(BACKGROUND_CONTEXT)).status, "done");
  const model = faux.getModel().id;
  modelUsage.finish(modelUsage.begin("chat", model), "complete", model);
  modelUsage.finish(modelUsage.begin("chat", "fixture-model"), "error", "fixture-model");
  modelUsage.begin("chat", model);
  assert.equal((await snapshot()).models.reason, "request_completed");
  modelUsage.finish(modelUsage.begin("chat", model), "error", model);
  assert.equal((await snapshot()).models.reason, "request_failed");
  modelUsage.finish(modelUsage.begin("chat", model), "cut-off", null);
  const local = [host, pi].map((path) => new DatabaseSync(path, { readOnly: true }));
  try {
    const versions = () => local.map((database) => database.prepare("PRAGMA data_version").get()?.data_version);
    const before = versions();
    const calls = faux.state.callCount;
    const firstRead = await snapshot();
    assert.equal(firstRead.chat.reason, "reply_failed");
    assert.equal(firstRead.models.reason, "request_cut_off");
    assert.deepEqual(await snapshot(), firstRead);
    assert.deepEqual(versions(), before);
    assert.equal(faux.state.callCount, calls);
  } finally {
    local.forEach((database) => database.close());
  }
});
