import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { morningBriefingId, type RoutineSources } from "../shared/contracts/routine.ts";
import { openRoutineDispatches } from "../src/routine-dispatch.ts";
import { openRoutines, RoutineConflict } from "../src/morning-routine.ts";

test("schedule changes require a current preview and resuming starts from the current time", async () => {
  using database = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE briefing_runs (request_id TEXT PRIMARY KEY)");
  let time = new Date("2026-03-06T12:00:00Z");
  const sources: RoutineSources = {
    calendar: { google: "unconfigured", calendarIds: ["primary"], timeZone: "America/New_York" },
    gmail: { google: "unconfigured", query: "is:unread" },
    github: { credentials: "missing", login: "", teams: [] },
  };
  const routine = openRoutines(database, () => sources, () => time, () => [], openRoutineDispatches(database)).forId(morningBriefingId)!;
  const { schedule } = routine.get();
  let resolutions = 0;
  const conversation = async () => { resolutions++; return 42; };

  await routine.save(schedule, routine.preview(schedule).version, false, conversation);
  assert.equal(routine.get().status, "off");
  assert.equal(routine.get().nextAt, null);
  await assert.rejects(routine.save(schedule, routine.preview(schedule).version, true, conversation), RoutineConflict);
  assert.equal(resolutions, 0);

  sources.gmail.google = "connected";
  const stale = routine.preview(schedule);
  sources.gmail.query = "is:read";
  await assert.rejects(routine.save(schedule, stale.version, true, conversation), /Review the updated preview/);
  assert.equal(resolutions, 0);

  const enabled = await routine.save(schedule, routine.preview(schedule).version, true, conversation);
  assert.equal(enabled.conversationId, 42);
  assert.equal(enabled.nextAt, "2026-03-06T13:00:00Z");

  sources.calendar.timeZone = "America/Chicago";
  routine.updateTimeZone(sources.calendar.timeZone);
  assert.equal(routine.get().nextAt, "2026-03-06T14:00:00Z");

  const paused = routine.pause(routine.get().revision);
  assert.equal(paused.nextAt, null);
  time = new Date("2026-03-09T15:00:00Z");
  const resumed = await routine.save(schedule, routine.preview(schedule).version, true, conversation);
  assert.equal(resumed.nextAt, "2026-03-10T13:00:00Z");
});
