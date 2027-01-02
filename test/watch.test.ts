import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { WatchAlert, WatchConfiguration, WatchPullRequest } from "../shared/contracts/watch.ts";
import { buildApp } from "../src/app.ts";
import { openPiSession } from "../src/pi-session.ts";
import { nextWatchOccurrence } from "../src/watch-config.ts";
import { WatchAlertEntry } from "../src/watch-draft.ts";
import { openWatches, WatchConflict } from "../src/watches.ts";

const source = "https://releases.example.org/product";
const config: WatchConfiguration = {
  name: "Release notes",
  source: { kind: "web", url: source },
  trigger: "version",
  schedule: { weekdays: [1, 2, 3, 4, 5], localTime: "09:00" },
  timeZone: "America/New_York",
  expiresAt: "2027-01-12T16:00:00.000Z",
  destination: { kind: "conversation", conversationId: 42 },
};
const day = (date: number, time = "14:00:00") => new Date(`2027-01-${String(date).padStart(2, "0")}T${time}Z`);
const versionPage = (url: string, version: string) => ({ url, status: "available" as const, excerpt: `Release ${version} is now available.` });

test("watch approval preserves the baseline through a gap and delivers one alert for v5 across restarts", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "66-watch-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let clock = day(4, "13:00:00");
  const results = ["v4", "v4", undefined, "v5", "v5"];
  const reads: string[] = [];
  const messages: WatchAlert[] = [];
  function open() {
    return openWatches({ path: join(folder, "host.sqlite"), now: () => clock, async readPage(url) {
      reads.push(url);
      const result = results.shift();
      return result ? versionPage(url, result) : { url, status: "unavailable", reason: "unreachable" };
    }, async publish(id, alert) {
      assert.equal(id, 42);
      messages.push(alert);
    } });
  }
  let watches = open();
  try {
    const preview = await watches.preview("preview", 1, config);
    assert.equal(preview.canStart, true);
    assert.equal(preview.baseline?.value, "v4");
    assert.match(preview.exampleAlert, /v4 to v5/);
    assert.equal(preview.nextAt, day(4).toISOString());
    assert.equal(watches.list().watches.length, 0);
    assert.throws(() => watches.start(preview.id, 2), WatchConflict);
    const watch = watches.start(preview.id, preview.revision);
    assert.equal(watches.start(preview.id, preview.revision).id, watch.id);
    await watches.checkSchedule();
    assert.deepEqual(reads, [source]);

    clock = day(4);
    await Promise.all([watches.checkSchedule(), watches.checkSchedule()]);
    assert.equal(watches.readWatch(watch.id)?.checks[0]?.status, "unchanged");
    clock = day(5);
    await watches.checkSchedule();
    assert.equal(watches.readWatch(watch.id)?.checks[0]?.status, "unavailable");
    assert.equal(watches.readWatch(watch.id)?.baseline.value, "v4");
    assert.match(watches.readWatch(watch.id)?.coverageGap ?? "", /unavailable/);
    await watches.close();
    watches = open();

    clock = day(6);
    await Promise.all([watches.checkSchedule(), watches.checkSchedule(), watches.checkSchedule()]);
    assert.equal(watches.readWatch(watch.id)?.baseline.value, "v5");
    assert.equal(watches.readWatch(watch.id)?.coverageGap, undefined);
    assert.equal(messages.length, 1);
    assert.match(messages[0]!.text, /v4 to v5/);
    clock = day(7);
    await watches.checkSchedule();
    assert.deepEqual(watches.readWatch(watch.id)?.checks.map(({ status }) => status), ["unchanged", "changed", "unavailable", "unchanged"]);
    assert.deepEqual(watches.readWatch(watch.id)?.alerts, messages);
    assert.deepEqual(reads, Array(5).fill(source));

    clock = day(13);
    await watches.checkSchedule();
    assert.equal(watches.readWatch(watch.id)?.state, "expired");
    assert.equal(watches.readWatch(watch.id)?.nextAt, null);
    assert.equal(messages.length, 1);
    assert.equal(reads.length, 5);
  } finally { await watches.close(); }
});

test("a watch postpones quiet-hours occurrences and handles repeated and skipped DST times", () => {
  const sunday = { ...config, schedule: { weekdays: [7], localTime: "02:30" }, expiresAt: "2027-11-09T16:00:00Z" };
  assert.equal(nextWatchOccurrence(sunday, new Date("2027-03-13T12:00:00Z")), "2027-03-14T07:00:00.000Z");
  const repeated = { ...sunday, schedule: { weekdays: [7], localTime: "01:30" } };
  assert.equal(nextWatchOccurrence(repeated, new Date("2027-11-06T12:00:00Z")), "2027-11-07T05:30:00.000Z");
  assert.equal(nextWatchOccurrence(repeated, new Date("2027-11-07T05:30:00Z")), null);
  const quiet = { ...config, schedule: { weekdays: [1, 2, 3, 4, 5], localTime: "23:00" }, quietHours: { start: "22:00", end: "08:00" } };
  assert.equal(nextWatchOccurrence(quiet, day(5, "10:00:00")), day(5, "13:00:00").toISOString());
  assert.equal(nextWatchOccurrence(quiet, day(5, "13:00:00")), day(6, "13:00:00").toISOString());
});

test("cancelling a watch while its read is in flight discards late results", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "66-watch-cancel-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let clock = day(4, "13:00:00");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  const watches = openWatches({ path: join(folder, "host.sqlite"), now: () => clock, async readPage(url) {
    if (!reads++) return versionPage(url, "v4");
    entered.resolve();
    await release.promise;
    return versionPage(url, "v5");
  }, async publish() { assert.fail("Cancelled watch published an alert."); } });
  try {
    const preview = await watches.preview("preview", 1, config);
    const watch = watches.start(preview.id, 1);
    await watches.checkSchedule();
    clock = day(4);
    const running = watches.checkSchedule();
    await entered.promise;
    assert.throws(() => watches.cancel(watch.id, 0), WatchConflict);
    const cancelled = watches.cancel(watch.id, watch.revision);
    assert.equal(cancelled?.state, "cancelled");
    assert.deepEqual(watches.cancel(watch.id, watch.revision), cancelled);
    release.resolve();
    await running;
    assert.deepEqual(watches.readWatch(watch.id)?.checks, []);
    assert.deepEqual(watches.readWatch(watch.id)?.alerts, []);
    assert.equal(watches.readWatch(watch.id)?.baseline.value, "v4");
  } finally {
    release.resolve();
    await watches.close();
  }
});

test("PR watch reports missing coverage and alerts only for newly failing checks", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "66-watch-pr-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const url = "https://github.com/acme/widget/pull/7";
  const status = (name: string, status: "passed" | "failed") => ({ name, status });
  const sample = (checks: Extract<WatchPullRequest, { kind: "available" }>["checks"]): WatchPullRequest => ({
    kind: "available", head: "current-commit", url, checks,
  });
  const steps: WatchPullRequest[] = [
    sample([status("Unit test", "passed")]),
    sample([]),
    sample([status("Unit test", "failed")]),
    sample([status("Unit test", "failed")]),
    sample([status("Unit test", "failed"), status("Build", "failed")]),
  ];
  let clock = day(4, "13:00:00");
  const watches = openWatches({ path: join(folder, "host.sqlite"), now: () => clock, async readPullRequest(owner, repo, number) {
    assert.deepEqual([owner, repo, number], ["acme", "widget", 7]);
    return steps.shift()!;
  }, async publish() { assert.fail("Activity-only watch tried to post."); } });
  try {
    const review = await watches.preview("preview", 1, { ...config, destination: { kind: "activity" },
      source: { kind: "github", owner: "acme", repo: "widget", number: 7 }, trigger: "checks-fail" });
    const { id } = watches.start(review.id, review.revision);
    await watches.checkSchedule();
    assert.partialDeepStrictEqual(watches.status(day(5).getTime()), { outcome: "overdue", reason: "watch_overdue" });
    assert.equal(steps.length, 4);
    clock = day(4);
    await watches.checkSchedule();
    assert.match(watches.readWatch(id)?.coverageGap ?? "", /no checks/);
    assert.partialDeepStrictEqual(watches.status(clock.getTime()), { outcome: "partial", reason: "watch_gap" });
    clock = day(5);
    await watches.checkSchedule();
    assert.equal(watches.readWatch(id)?.coverageGap, undefined);
    assert.partialDeepStrictEqual(watches.status(clock.getTime()), { outcome: "success", reason: "watch_observed" });
    clock = day(6);
    await watches.checkSchedule();
    clock = day(7);
    await watches.checkSchedule();
    const alerts = watches.readWatch(id)?.alerts;
    assert.equal(alerts?.length, 2);
    assert.match(alerts?.[0]?.text ?? "", /newly failing checks: Build/);
    assert.match(alerts?.[1]?.text ?? "", /newly failing checks: Unit test/);
  } finally { await watches.close(); }
});

test("HTTP chat watch requires the latest reviewed revision and posts an idempotent entry to chat", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "66-watch-http-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const models = createModels();
  const faux = fauxProvider({ models: [{ id: "watch-fixture" }], tokensPerSecond: 0 });
  models.setProvider(faux.provider);
  const session = await openPiSession(join(folder, "pi.sqlite"), models, { provider: faux.provider.id, modelId: faux.getModel().id },
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  const { destination: _destination, ...draft } = config;
  faux.setResponses([fauxAssistantMessage(fauxToolCall("draft_watch", draft), { stopReason: "toolUse" })]);
  const conversationId = await session.createThread(crypto.randomUUID());
  const thread = (await session.getThread(conversationId))!;
  const submission = await thread.submit(`Watch the version at ${source} every weekday at 09:00.`, crypto.randomUUID());
  await submission.wait(BACKGROUND_CONTEXT);
  const reads: string[] = [];
  let clock = day(4, "13:00:00");
  let version = "v4";
  let deliveries = 0;
  const watches = openWatches({ path: join(folder, "pi.sqlite.host.sqlite"), now: () => clock, async readPage(url) {
    reads.push(url);
    return versionPage(url, version);
  }, async publish(id, alert) {
    await session.publishWatchAlert(id, alert);
    if (++deliveries === 1) throw new Error("Simulated lost post acknowledgement");
  } });
  const app = buildApp(3066, false, { session, watches, ownerToken: "fixture" });
  try {
    const origin = "http://127.0.0.1:3066";
    const headers = { authorization: "Bearer fixture", host: "127.0.0.1:3066", origin };
    const call = async (url: string, method: "GET" | "POST" | "PUT" = "GET", payload?: object, status = 200) => {
      const response = await app.inject({ url, headers, method, payload });
      assert.equal(response.statusCode, status, response.body);
      return response.json();
    };
    const capabilities = await call("/api/chat/capabilities");
    assert.equal(capabilities.watches, true);
    const base = `/api/conversations/${conversationId}`;
    const { messages } = await call(`${base}/messages`);
    const offer = messages.find(({ watchDraft }: { watchDraft?: boolean }) => watchDraft);
    assert.ok(offer);
    const entryPath = `${base}/watch-drafts/${offer.id}`;
    const unreviewed = await call(entryPath);
    assert.equal(unreviewed.configuration.destination.conversationId, conversationId);
    assert.equal(unreviewed.preview, undefined);
    assert.deepEqual(reads, []);
    assert.equal((await app.inject({ url: entryPath, headers: { host: headers.host } })).statusCode, 401);
    const preview = await call(`${entryPath}/preview`, "POST", { revision: 0 });
    assert.equal(preview.preview.baseline.value, "v4");
    const replacement = { ...unreviewed.configuration, schedule: { weekdays: [1, 2, 3, 4, 5], localTime: "10:00" } };
    const edited = await call(entryPath, "PUT", { revision: 0, configuration: replacement });
    assert.equal(edited.revision, 1);
    await call(`${entryPath}/start`, "POST", { revision: 0, previewId: preview.preview.id }, 409);
    assert.deepEqual((await call("/api/watches")).watches, []);
    const revised = await call(`${entryPath}/preview`, "POST", { revision: 1 });
    const started = await call(`${entryPath}/start`, "POST", { revision: 1, previewId: revised.preview.id });
    const retry = await call(`${entryPath}/start`, "POST", { revision: 1, previewId: revised.preview.id });
    assert.equal(retry.watch.id, started.watch.id);
    await watches.checkSchedule();
    version = "v5";
    clock = day(4, "15:00:00");
    await watches.checkSchedule();
    clock = day(4, "15:01:00");
    await watches.checkSchedule();
    assert.equal(deliveries, 2);
    assert.equal((await thread.messages()).entries.filter(WatchAlertEntry.is).length, 1);
    const transcript = (await call(`${base}/messages`)).messages;
    assert.equal(transcript.filter(({ text }: { text: string }) => text.includes("version changed from v4 to v5")).length, 1);
  } finally { await app.close(); }
});

test("a version watch with multiple version mentions asks for an unambiguous page", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "66-watch-version-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const watches = openWatches({ path: join(folder, "host.sqlite"), now: () => day(4, "13:00:00"),
    async readPage(url) { return { url, status: "available", title: "Releases", excerpt: "Compare v4 and v5." }; },
    async publish() {} });
  try {
    const result = await watches.preview("preview", 1, config);
    assert.equal(result.canStart, false);
    assert.match(result.coverageGap ?? "", /unambiguous/);
    assert.throws(() => watches.start("preview", 1), WatchConflict);
  } finally { await watches.close(); }
});
