import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { openPiSession } from "../src/pi-session.ts";
import { openBriefings, type Briefings } from "../src/briefings.ts";
import type { RoutineDraft } from "../shared/contracts/routine.ts";
import { gitHubFixture } from "./fixtures/github.ts";

const catchUpMs = 2 * 60 * 60_000;
const thread = 42;

test("startup reuses a routine thread allocated before its host assignment was saved", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-routine-thread-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const piPath = join(directory, "pi.sqlite");
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  let now = new Date("2026-12-26T07:00:00Z");
  const config = {
    path: piPath + ".host.sqlite", keyPath: join(directory, "google.key"), redirectUri: "http://127.0.0.1:3066",
    now: () => now, catchUpMs,
    readWebSource: async (url: string) => ({ url, status: "available" as const, excerpt: "Release notes" }),
  };
  const id = randomUUID();
  const draft: RoutineDraft = {
    type: "briefing", name: "Release notes", schedule: { weekdays: [6], localTime: "08:00" }, timeZone: "UTC",
    sourceIds: [], webSources: [{ url: "https://nodejs.org/feed", verification: { status: "readable", checkedAt: now.toISOString() } }],
  };
  let allocatedId: number | undefined;
  const originalPi = await openPiSession(piPath, models, model);
  const original = openBriefings({
    ...config,
    async resolveRoutineThread(routine) {
      assert.equal(original.routines.forId(id)?.configuration().status, "enabled");
      allocatedId = await originalPi.routineThread(routine);
      throw new Error("Interrupted before host assignment");
    },
  });
  const dueAt = "2026-12-26T08:00:00Z";
  try {
    const preview = original.routines.previewDraft(draft, id, 0);
    const saved = original.routines.createFromDraft(id, draft, 0, preview.version, true);
    assert.equal(saved.conversationId, null);
    assert.equal(saved.nextAt, dueAt);
    assert.equal((await originalPi.listThreads()).conversations.length, 1);
    const afterAttachmentFailure = await original.finishRoutineSave(saved);
    assert.ok(allocatedId);
    assert.equal(afterAttachmentFailure.status, "enabled");
    assert.equal(afterAttachmentFailure.conversationId, null);
    assert.deepEqual(original.activity(), []);
  } finally {
    await original.close();
    await originalPi.close();
  }

  now = new Date("2026-12-26T08:20:00Z");
  const restoredPi = await openPiSession(piPath, models, model);
  const restored = openBriefings({ ...config, resolveRoutineThread: restoredPi.routineThread });
  try {
    restored.resume();
    restored.checkSchedule();
    for (let attempt = 0; attempt < 200 && restored.activity()[0]?.status !== "succeeded"; attempt++) await setTimeout(5);
    restored.checkSchedule();
    assert.equal(restored.routines.forId(id)?.get().conversationId, allocatedId);
    const { conversations } = await restoredPi.listThreads();
    assert.deepEqual(conversations.filter(({ kind }) => kind === "briefing").map(({ id, title }) => [id, title]),
      [[allocatedId, draft.name]]);
    const runs = restored.activity();
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.conversationId, allocatedId);
    assert.equal(runs[0]?.scheduledAt, new Date(dueAt).toISOString());
    assert.equal(runs[0]?.status, "succeeded");
  } finally {
    await restored.close();
    await restoredPi.close();
  }
});

test("missed briefings are recorded once and an accepted run is recovered outside the catch-up window", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-dispatch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = new Date("2026-12-24T20:00:00Z");
  const pulls: string[] = [];
  const github = gitHubFixture(join(directory, "github.pem"), pulls, { pages: [["owner/app"]] });
  const config = {
    path: join(directory, "host.sqlite"), keyPath: join(directory, "google.key"),
    redirectUri: "http://127.0.0.1:3066", github: github.credentials, fetch: github.fetch,
    catchUpMs, now: () => now,
  };
  const service = openBriefings(config);
  service.saveSettings({ calendarIds: ["primary"], timeZone: "UTC" });
  service.saveGitHubSettings({ login: "owner", teams: [] });
  const schedule = { weekdays: [4, 5, 6, 7], localTime: "23:30" };
  service.routine.save(schedule, service.routine.preview(schedule).version, false);
  const enabled = service.routine.save(schedule, service.routine.preview(schedule).version, true);
  service.routine.attachConversation(thread);

  now = new Date("2026-12-27T00:30:00Z");
  const wake = { revision: enabled.revision, dueAt: enabled.nextAt! };
  assert.partialDeepStrictEqual(service.status(now.getTime()), { outcome: "overdue", reason: "schedule_overdue" });
  const [first, second] = await Promise.all([
    Promise.resolve().then(() => service.routine.claimDue(catchUpMs, wake)),
    Promise.resolve().then(() => service.routine.claimDue(catchUpMs, wake)),
  ]);
  assert.ok(first?.dispatch);
  assert.equal(second, undefined);
  const dispatch = first.dispatch;
  assert.deepEqual(service.activity().map(({ status }) => status), ["queued", "skipped", "skipped"]);
  assert.equal(service.list(thread).length, 0);
  assert.partialDeepStrictEqual(service.status(now.getTime()), { outcome: "running", reason: "schedule_pending" });
  assert.partialDeepStrictEqual(service.status(now.getTime() + catchUpMs), { outcome: "overdue", reason: "schedule_overdue" });
  await service.close();

  const afterClaim = openBriefings(config);
  try {
    assert.equal(afterClaim.routine.claimDue(catchUpMs)?.dispatch?.requestId, dispatch.requestId);
    const run = afterClaim.start(dispatch.requestId, thread, dispatch);
    assert.equal(run.date, "2026-12-26");
    assert.equal(run.requestedAt, "2026-12-27T00:30:00.000Z");
    for (let attempt = 0; attempt < 200 && !afterClaim.completedRun(thread, dispatch.requestId); attempt++) await setTimeout(5);
    assert.ok(afterClaim.completedRun(thread, dispatch.requestId));
  } finally {
    await afterClaim.close();
  }

  const reads = pulls.length;
  assert.ok(reads > 0);
  now = new Date("2026-12-27T04:30:00Z");
  const afterStart = openBriefings(config);
  try {
    afterStart.resume();
    afterStart.checkSchedule();
    assert.equal(afterStart.activity().length, 3);
    assert.equal(afterStart.activity()[0]?.requestId, dispatch.requestId);
    assert.equal(afterStart.activity()[0]?.status, "succeeded");
    assert.partialDeepStrictEqual(afterStart.status(now.getTime()), { outcome: "success", reason: "run_completed" });
    assert.equal(afterStart.routine.claimDue(catchUpMs)?.dispatch, undefined);
    assert.equal(afterStart.routine.get().nextAt, "2026-12-27T23:30:00Z");
    assert.equal(afterStart.list(thread).length, 1);
    assert.equal(pulls.length, reads);
  } finally {
    await afterStart.close();
  }
});

test("startup delivers a still-eligible pending run and pause skips an unstarted occurrence", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-pending-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = new Date("2026-12-26T07:00:00Z");
  const github = gitHubFixture(join(directory, "github.pem"), [], { pages: [[]] });
  const config = {
    path: join(directory, "host.sqlite"), keyPath: join(directory, "google.key"),
    redirectUri: "http://127.0.0.1:3066", github: github.credentials, fetch: github.fetch,
    now: () => now, catchUpMs,
  };
  const before = openBriefings(config);
  before.saveSettings({ calendarIds: ["primary"], timeZone: "UTC" });
  before.saveGitHubSettings({ login: "owner", teams: [] });
  const schedule = { weekdays: [6, 7], localTime: "08:00" };
  before.routine.save(schedule, before.routine.preview(schedule).version, false);
  before.routine.save(schedule, before.routine.preview(schedule).version, true);
  before.routine.attachConversation(thread);
  now = new Date("2026-12-26T08:20:00Z");
  const pending = before.routine.claimDue(catchUpMs)?.dispatch;
  assert.ok(pending);
  await before.close();

  const restored = openBriefings(config);
  try {
    restored.resume();
    for (let attempt = 0; attempt < 200 && !restored.completedRun(thread, pending.requestId); attempt++) await setTimeout(5);
    assert.ok(restored.completedRun(thread, pending.requestId));
    assert.equal(restored.activity().length, 1);

    now = new Date("2026-12-27T08:20:00Z");
    const current = restored.routine.get();
    const wake = { revision: current.revision, dueAt: current.nextAt! };
    assert.ok(restored.routine.claimDue(catchUpMs)?.dispatch);
    restored.routine.pause(current.revision);
    restored.checkSchedule(wake);
    restored.checkSchedule();
    assert.equal(restored.activity()[0]?.status, "skipped");
    assert.equal(restored.activity()[0]?.reason, "Routine paused");
    assert.partialDeepStrictEqual(restored.status(now.getTime()), { outcome: "paused", reason: "schedule_paused" });
    assert.equal(restored.list(thread).length, 1);
  } finally {
    await restored.close();
  }
});


test("one Pi wake delivers both routines due at the same instant", { timeout: 5000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-automatic-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const piPath = join(directory, "pi.sqlite");
  const path = piPath + ".host.sqlite";
  const github = gitHubFixture(join(directory, "github.pem"), [], { pages: [[]] });
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage("No pull requests are waiting for review."),
    fauxAssistantMessage("No pull requests are waiting for review."),
  ]);
  let service: Briefings;
  const session = await openPiSession(piPath, models, { provider: faux.provider.id, modelId: faux.getModel().id },
    undefined, (wake) => service.checkSchedule(wake));
  service = openBriefings({
    path, keyPath: join(directory, "google.key"), redirectUri: "http://127.0.0.1:3066",
    github: github.credentials, fetch: github.fetch, armRoutineWake: session.armRoutineWake,
    summarize: session.summarizeBriefing,
  });
  try {
    service.saveSettings({ calendarIds: ["primary"], timeZone: "UTC" });
    service.saveGitHubSettings({ login: "owner", teams: [] });
    const schedule = service.routine.get().schedule;
    service.routine.save(schedule, service.routine.preview(schedule).version, false);
    service.routine.save(schedule, service.routine.preview(schedule).version, true);
    const morningThread = await session.routineThread(service.routine.configuration());
    service.routine.attachConversation(morningThread);
    const review = service.routines.create({
      requestId: randomUUID(), name: "Review queue", schedule, sourceIds: ["github"], timeZone: "UTC",
    });
    const custom = service.routines.forId(review.id)!;
    custom.save(schedule, custom.preview(schedule).version, true);
    const reviewThread = await session.routineThread(review);
    custom.attachConversation(reviewThread);
    const dueAt = new Date(Date.now() + 400).toISOString();
    {
      using database = new DatabaseSync(path);
      database.prepare("UPDATE routines SET value = json_set(value, '$.nextAt', ?)").run(dueAt);
    }
    session.resume();
    service.resume();
    assert.equal(service.activity().length, 0);
    for (let attempt = 0; attempt < 250 && service.activity().filter((run) => run.status === "succeeded").length < 2; attempt++) {
      await setTimeout(10);
    }
    service.checkSchedule();
    const runs = service.activity();
    assert.equal(runs.length, 2);
    assert.deepEqual(new Set(runs.map(({ conversationId }) => conversationId)), new Set([morningThread, reviewThread]));
    assert.ok(runs.every((run) => run.status === "succeeded" && run.scheduledAt === dueAt));
    assert.equal(new Set(runs.map(({ requestId }) => requestId)).size, 2);
    const reviewRun = runs.find(({ routineName }) => routineName === review.name)!;
    const saved = service.completedRun(reviewRun.conversationId, reviewRun.requestId);
    assert.deepEqual(saved?.sourceIds, ["github"]);
    assert.equal(saved?.calendar.reason, "excluded");
    assert.equal(saved?.gmail, undefined);
    assert.equal(faux.state.callCount, 2);
    assert.ok(service.routines.list().every((routine) => Date.parse(routine.nextAt!) > Date.parse(dueAt)));
  } finally {
    await service.close();
    await session.close();
  }
});


test("restart applies catch-up and pause separately for each enabled routine", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-multi-recovery-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = new Date("2026-12-26T06:00:00Z");
  const github = gitHubFixture(join(directory, "github.pem"), [], { pages: [[]] });
  const config = {
    path: join(directory, "host.sqlite"), keyPath: join(directory, "google.key"),
    redirectUri: "http://127.0.0.1:3066", github: github.credentials, fetch: github.fetch,
    now: () => now, catchUpMs,
  };
  const first = openBriefings(config);
  try {
    first.saveGitHubSettings({ login: "owner", teams: [] });
    for (const [conversationId, name, localTime] of [[51, "Early PRs", "07:00"], [52, "Late PRs", "08:00"], [53, "Paused PRs", "08:00"]] as const) {
      const schedule = { weekdays: [6, 7], localTime };
      const saved = first.routines.create({ requestId: randomUUID(), name, schedule, timeZone: "UTC", sourceIds: ["github"] });
      const routine = first.routines.forId(saved.id)!;
      const enabled = routine.save(schedule, routine.preview(schedule).version, true);
      routine.attachConversation(conversationId);
      if (conversationId === 53) routine.pause(enabled.revision);
    }
  } finally {
    await first.close();
  }

  now = new Date("2026-12-27T09:30:00Z");
  const restored = openBriefings(config);
  try {
    restored.resume();
    restored.checkSchedule();
    const runs = restored.activity();
    assert.equal(runs.length, 4);
    assert.partialDeepStrictEqual(restored.status(now.getTime()), { outcome: "overdue", reason: "occurrence_missed" });
    assert.ok(runs.filter((run) => run.routineName === "Early PRs").every((run) => run.status === "skipped"));
    const late = runs.filter((run) => run.routineName === "Late PRs");
    assert.equal(late.length, 2);
    assert.equal(late[0]?.scheduledAt, "2026-12-27T08:00:00.000Z");
    assert.equal(late[1]?.status, "skipped");
    const latest = late[0]!;
    for (let attempt = 0; attempt < 100 && !restored.completedRun(52, latest.requestId); attempt++) await setTimeout(10);
    assert.ok(restored.completedRun(52, latest.requestId));
    assert.deepEqual(restored.list(52).map(({ requestId }) => requestId), [latest.requestId]);
    assert.equal(restored.list(53).length, 0);
  } finally {
    await restored.close();
  }
});
