import assert from "node:assert/strict";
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
import { gitHubFixture } from "./fixtures/github.ts";

const catchUpMs = 2 * 60 * 60_000;
const thread = 42;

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
  await service.routine.save(schedule, service.routine.preview(schedule).version, false, async () => thread);
  const enabled = await service.routine.save(schedule, service.routine.preview(schedule).version, true, async () => thread);

  now = new Date("2026-12-27T00:30:00Z");
  const wake = { revision: enabled.revision, dueAt: enabled.nextAt! };
  const [first, second] = await Promise.all([
    Promise.resolve().then(() => service.routine.claimDue(catchUpMs, wake)),
    Promise.resolve().then(() => service.routine.claimDue(catchUpMs, wake)),
  ]);
  assert.ok(first?.dispatch);
  assert.equal(second, undefined);
  const dispatch = first.dispatch;
  assert.deepEqual(service.activity().map(({ status }) => status), ["queued", "skipped", "skipped"]);
  assert.equal(service.list(thread).length, 0);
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
  await before.routine.save(schedule, before.routine.preview(schedule).version, false, async () => thread);
  await before.routine.save(schedule, before.routine.preview(schedule).version, true, async () => thread);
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
    assert.equal(restored.list(thread).length, 1);
  } finally {
    await restored.close();
  }
});


test("the Pi wake starts a real host run without a browser or a periodic scan", { timeout: 5000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-automatic-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const piPath = join(directory, "pi.sqlite");
  const path = piPath + ".host.sqlite";
  const github = gitHubFixture(join(directory, "github.pem"), [], { pages: [[]] });
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage("No pull requests are waiting for review.")]);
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
    await service.routine.save(schedule, service.routine.preview(schedule).version, false, session.briefingThread);
    const enabled = await service.routine.save(schedule, service.routine.preview(schedule).version, true, session.briefingThread);
    const dueAt = new Date(Date.now() + 400).toISOString();
    {
      using database = new DatabaseSync(path);
      database.prepare("UPDATE routines SET value = json_set(value, '$.nextAt', ?) WHERE id = 'morning-briefing'").run(dueAt);
    }
    session.resume();
    service.resume();
    assert.equal(service.activity().length, 0);
    for (let attempt = 0; attempt < 250 && service.activity()[0]?.status !== "succeeded"; attempt++) await setTimeout(10);
    const [run] = service.activity();
    assert.equal(run?.status, "succeeded");
    assert.equal(run.scheduledAt, dueAt);
    assert.equal(run.conversationId, enabled.conversationId);
    assert.equal(service.activity().length, 1);
    assert.equal(faux.state.callCount, 1);
    assert.ok(Date.parse(service.routine.get().nextAt!) > Date.parse(dueAt));
  } finally {
    await service.close();
    await session.close();
  }
});
