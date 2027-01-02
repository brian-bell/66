import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setImmediate, setTimeout } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { join } from "node:path";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { buildApp } from "../src/app.ts";
import { openPiSession } from "../src/pi-session.ts";
import { openModelUsage } from "../src/model-usage.ts";
import { openBriefings } from "../src/briefings.ts";
import { openWatches } from "../src/watches.ts";
import { readStatusToken } from "../src/status.ts";
import { skillOffer } from "../src/skills/invoking.ts";
import { researchQuestion, schedulePlan, scheduleUrl } from "./fixtures/research.ts";

const origin = new URL("https://status.example.test");
const ownerToken = "disposable-owner-token";
const token = "disposable-separate-status-token-00000000000";
const endpoint = "/api/status/v1";

async function fixture(t: { after: (close: () => Promise<void>) => void }, enable: boolean, research = false) {
  const directory = await mkdtemp(join(tmpdir(), "66-status-"));
  const models = createModels();
  const faux = fauxProvider({ tokensPerSecond: 0 });
  models.setProvider(faux.provider);
  const pi = join(directory, "pi.sqlite");
  const host = `${pi}.host.sqlite`;
  const entered = Promise.withResolvers<void>();
  const session = await openPiSession(pi, models,
    { provider: faux.provider.id, modelId: faux.getModel().id }, undefined, undefined, undefined, undefined,
    research ? { search: async (_query, signal) => {
      entered.resolve();
      await setTimeout(60_000, undefined, { signal });
      return [];
    } } : undefined);
  const noProvider = async (): Promise<never> => assert.fail("Status polling called a provider");
  const modelUsage = openModelUsage(host);
  const briefings = openBriefings({ path: host, keyPath: join(directory, "google.key"), redirectUri: origin.origin, fetch: noProvider });
  const watches = openWatches({ path: host, publish: noProvider, readPullRequest: noProvider, readPage: noProvider });
  const app = buildApp(3066, false, { session, ownerToken, modelUsage, briefings, watches,
    closeUsage: async () => modelUsage.close(),
    ...(enable && { status: { token, revision: "a".repeat(40), modelId: faux.getModel().id } }),
  }, origin);
  t.after(async () => { try { await app.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  return { app, session, faux, modelUsage, host, pi, entered };
}

test("status accepts only its scoped bearer on the exact originless GET", async (t) => {
  const { app, session, faux } = await fixture(t, true);
  assert.throws(() => buildApp(3066, false, { session, ownerToken,
    status: { token: ownerToken, revision: "a".repeat(40), modelId: faux.getModel().id },
  }, origin), /Status token must be separate from the owner token/);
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

test("status reads passive saved outcomes without writes or content", { timeout: 5_000 }, async (t) => {
  const { app, session, faux, modelUsage, host, pi, entered } = await fixture(t, true, true);
  const headers = { host: origin.host, authorization: `Bearer ${token}` };
  const revision = "a".repeat(40);
  async function snapshot() {
    const result = await app.inject({ url: endpoint, headers });
    assert.equal(result.statusCode, 200);
    const body = result.json();
    assert.equal(body.revision, revision);
    assert.equal(body.schemaVersion, 1);
    assert.deepEqual(Object.keys(body.functions).sort(), ["chat", "deepResearch", "models", "routines", "watches"]);
    assert.doesNotMatch(result.body, /private|fixture-model|synthetic error/);
    return body.functions;
  }
  async function chatOutcome(outcome: string) {
    const signal = AbortSignal.timeout(2000);
    while (session.chatStatus().outcome !== outcome) await setImmediate(undefined, { signal });
  }
  const empty = await snapshot();
  assert.partialDeepStrictEqual(empty.chat, { outcome: "no_recent_evidence", reason: "no_runs" });
  assert.partialDeepStrictEqual(empty.models, { outcome: "no_recent_evidence", reason: "no_runs" });
  assert.partialDeepStrictEqual(empty.routines, { outcome: "not_configured", reason: "no_schedule" });
  assert.partialDeepStrictEqual(empty.deepResearch, { outcome: "no_recent_evidence", reason: "no_runs" });
  assert.partialDeepStrictEqual(empty.watches, { outcome: "not_configured", reason: "no_active_watches" });
  faux.setResponses([fauxAssistantMessage("private reply"), fauxAssistantMessage("private partial", { stopReason: "length" }),
    fauxAssistantMessage("synthetic error", { stopReason: "error", errorMessage: "synthetic error" }),
    fauxAssistantMessage("private temporary reply")]);
  const first = await session.submit("private message", "saved-success");
  assert.equal((await first.wait(BACKGROUND_CONTEXT)).status, "done");
  await chatOutcome("success");
  assert.partialDeepStrictEqual((await snapshot()).chat, { outcome: "success", reason: "reply_completed" });
  const capped = await session.submit("private long request", "saved-partial");
  assert.equal((await capped.wait(BACKGROUND_CONTEXT)).status, "done");
  await chatOutcome("partial");
  assert.partialDeepStrictEqual((await snapshot()).chat, { outcome: "partial", reason: "reply_partial" });
  const second = await session.submit("private follow-up", "saved-error");
  assert.equal((await second.wait(BACKGROUND_CONTEXT)).status, "unanswered");
  await chatOutcome("failed");
  const id = await session.createThread("temporary", { mode: "temporary" });
  const thread = (await session.getThread(id))!;
  const temporary = await thread.submit("private temporary message", "temporary-turn");
  assert.equal((await temporary.wait(BACKGROUND_CONTEXT)).status, "done");
  assert.partialDeepStrictEqual((await snapshot()).chat, { outcome: "failed", reason: "reply_failed" });
  const model = faux.getModel().id;
  modelUsage.finish(modelUsage.begin("chat", model), "complete", model);
  modelUsage.finish(modelUsage.begin("chat", "fixture-model"), "error", "fixture-model");
  modelUsage.begin("chat", model);
  assert.partialDeepStrictEqual((await snapshot()).models, { outcome: "success", reason: "request_completed" });
  modelUsage.finish(modelUsage.begin("chat", model), "error", model);
  assert.partialDeepStrictEqual((await snapshot()).models, { outcome: "failed", reason: "request_failed" });
  modelUsage.finish(modelUsage.begin("chat", model), "cut-off", null);
  const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const query = "Node.js 24 LTS schedule";
  faux.appendResponses([
    tool("run_skill", { skillId: "deep-research", brief: researchQuestion, queries: [query], urls: [scheduleUrl] }),
    tool("plan_research", schedulePlan), tool("web_search", { query }),
  ]);
  const offerTurn = await session.submit(researchQuestion, "research-offer");
  await offerTurn.wait(BACKGROUND_CONTEXT);
  const watch = await session.watch();
  const offer = watch.value.entries.findLast(skillOffer);
  await watch.stop();
  assert.ok(offer);
  const started = await session.skills.start(session.conversationId, offer.id, 1);
  assert.ok(started?.run);
  await entered.promise;
  await session.skills.stop(started.run.conversationId);
  assert.partialDeepStrictEqual((await snapshot()).deepResearch, { outcome: "stopped", reason: "research_stopped" });

  const at = Date.now();
  const iso = (offset: number) => new Date(at + offset).toISOString();
  const seed = new DatabaseSync(host);
  try {
    const expiry = seed.prepare(`INSERT INTO watches (id, preview_id, revision, state, configuration, sample, next_at, expires_at)
      VALUES ('expired-fixture', 'preview-fixture', 1, 'active', '{}', '{}', ?, ?)`);
    expiry.run(iso(-20_000), iso(-10_000));
    const routine = seed.prepare("INSERT INTO routines (id, value) VALUES (?, ?)");
    const dispatch = seed.prepare("INSERT INTO routine_dispatches VALUES (?, ?, ?, 42, 'UTC', 'delivered', NULL)");
    const run = seed.prepare("INSERT INTO briefing_runs (request_id, conversation_id, requested_at, preferences, value) VALUES (?, 42, ?, '{}', ?)");
    const calendar = { events: [], coverage: [], conflictIds: [] };
    function scheduled(id: string, offset: number, result: object) {
      const time = iso(offset);
      routine.run(id, JSON.stringify({ status: "enabled", nextAt: iso(60_000) }));
      dispatch.run(id, time, id);
      run.run(id, time, JSON.stringify({ ...result, requestedAt: time, requestId: id, conversationId: 42, timeZone: "UTC" }));
    }
    scheduled("stopped", -3000, { status: "interrupted" });
    assert.partialDeepStrictEqual((await snapshot()).routines, { outcome: "stopped", reason: "run_stopped" });
    scheduled("calendar", -2000, { status: "completed", calendar: { ...calendar, status: "unavailable", reason: "connect" } });
    assert.partialDeepStrictEqual((await snapshot()).routines, { outcome: "failed", reason: "calendar_reconnect" });
    scheduled("gmail", -1000, { status: "completed", calendar: { ...calendar, status: "available" },
      gmail: { status: "unavailable", reason: "connect", query: "private query", candidates: [] } });
    assert.partialDeepStrictEqual((await snapshot()).routines, { outcome: "failed", reason: "calendar_reconnect" });
    seed.prepare("UPDATE routines SET value = ? WHERE id = 'calendar'").run(JSON.stringify({ status: "paused" }));
    assert.partialDeepStrictEqual((await snapshot()).routines, { outcome: "partial", reason: "gmail_reconnect" });
  } finally {
    seed.close();
  }

  const local = [host, pi].map((path) => new DatabaseSync(path, { readOnly: true }));
  try {
    const versions = () => local.map((database) => database.prepare("PRAGMA data_version").get()?.data_version);
    const before = versions();
    const calls = faux.state.callCount;
    const firstRead = await snapshot();
    assert.partialDeepStrictEqual(firstRead.deepResearch, { outcome: "stopped", reason: "research_stopped" });
    assert.partialDeepStrictEqual(firstRead.routines, { outcome: "partial", reason: "gmail_reconnect" });
    assert.partialDeepStrictEqual(firstRead.watches, { outcome: "not_configured", reason: "no_active_watches" });
    assert.equal(local[0]!.prepare("SELECT state FROM watches WHERE id = 'expired-fixture'").get()?.state, "active");
    assert.partialDeepStrictEqual(firstRead.models, { outcome: "stopped", reason: "request_cut_off" });
    assert.deepEqual(await snapshot(), firstRead);
    assert.deepEqual(versions(), before);
    assert.equal(faux.state.callCount, calls);
  } finally {
    local.forEach((database) => database.close());
  }
});


test("status reads a dedicated private token file and refuses unsafe file shapes", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "66-status-token-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "token");
  const link = join(folder, "link");
  await writeFile(file, `${token}\n`, { mode: 0o600 });
  assert.equal(readStatusToken(file), token);
  await symlink(file, link);
  assert.throws(() => readStatusToken(link), { code: "ELOOP" });
  assert.throws(() => readStatusToken(join(process.cwd(), "package.json")), /outside the checkout/);
  await chmod(file, 0o640);
  assert.throws(() => readStatusToken(file), /owner-only/);
  await chmod(file, 0o600);
  await writeFile(file, "malformed");
  assert.throws(() => readStatusToken(file), /Invalid status token/);
});
