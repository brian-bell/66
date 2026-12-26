import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { openBriefings } from "../src/briefings.ts";
import { openRoutineDispatches } from "../src/routine-dispatch.ts";
import { morningBriefingId } from "../shared/contracts/routine.ts";

test("migrates Morning briefing in place and keeps each new routine's settings and history separate", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "66-routine-migration-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "host.sqlite");
  const config = { path, keyPath: join(folder, "key"), redirectUri: "http://127.0.0.1:3066", now: () => new Date("2026-12-26T12:00:00Z") };
  const schedule = { weekdays: [1, 3, 5], localTime: "10:45" };
  const legacy = { schedule, timeZone: "America/New_York", status: "enabled", revision: 7, conversationId: 42,
    nextAt: "2026-12-28T15:45:00Z" };
  const requestId = randomUUID();
  {
    using db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE morning_routine (singleton INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE briefing_thread (singleton INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL);
      CREATE TABLE briefing_runs (request_id TEXT PRIMARY KEY, conversation_id INTEGER NOT NULL,
        requested_at TEXT NOT NULL, preferences TEXT NOT NULL, value TEXT NOT NULL);
      INSERT INTO briefing_thread VALUES (1, 42);
    `);
    db.prepare("INSERT INTO morning_routine VALUES (1, ?)").run(JSON.stringify(legacy));
    const requestedAt = "2026-12-25T15:45:00.000Z";
    db.prepare("INSERT INTO briefing_runs VALUES (?, 42, ?, '{}', ?)").run(requestId, requestedAt,
      JSON.stringify({ requestId, requestedAt, timeZone: legacy.timeZone, conversationId: 42, date: "2026-12-25", status: "interrupted" }));
    openRoutineDispatches(db).enqueue(morningBriefingId, "2026-12-23T15:45:00Z", 42, legacy.timeZone);
  }

  const routineId = randomUUID();
  const first = openBriefings(config);
  try {
    const { id, name, sourceIds, recentRuns, ...migrated } = first.routine.get();
    assert.equal(id, morningBriefingId);
    assert.equal(name, "Morning briefing");
    assert.deepEqual(sourceIds, ["calendar", "gmail", "github"]);
    assert.deepEqual(migrated, legacy);
    assert.equal(recentRuns.length, 2);
    assert.equal(recentRuns[0]?.requestId, requestId);
    assert.equal(recentRuns[1]?.status, "queued");

    const draft = { requestId: routineId, name: "Review queue", schedule, sourceIds: ["github"] as const, timeZone: "UTC" };
    const created = first.routines.create({ ...draft, sourceIds: [...draft.sourceIds] });
    assert.equal(created.status, "paused");
    assert.deepEqual(created.recentRuns, []);
    assert.equal(first.routines.create({ ...draft, sourceIds: [...draft.sourceIds] }).id, created.id);
    const handle = first.routines.forId(created.id)!;
    handle.attachConversation(87);
    first.start(randomUUID(), 87, undefined, created);
  } finally {
    await first.close();
  }

  const second = openBriefings(config);
  try {
    const routines = second.routines.list();
    assert.deepEqual(routines.map(({ id }) => id), [morningBriefingId, routineId]);
    assert.equal(routines[0]?.revision, legacy.revision);
    assert.deepEqual(routines[0]?.recentRuns.map(({ conversationId }) => conversationId), [42, 42]);
    assert.equal(routines[1]?.timeZone, "UTC");
    assert.equal(routines[1]?.conversationId, 87);
    assert.deepEqual(routines[1]?.sourceIds, ["github"]);
    assert.equal(routines[1]?.recentRuns[0]?.routineName, "Review queue");
    second.resume();
    const run = second.list(87)[0]!;
    for (let i = 0; i < 100 && !second.completedRun(87, run.requestId); i++) await setTimeout(10);
    const completed = second.completedRun(87, run.requestId);
    assert.equal(completed?.calendar.reason, "excluded");
    assert.equal(completed?.gmail, undefined);
    assert.ok(completed?.github);
  } finally {
    await second.close();
  }
});
