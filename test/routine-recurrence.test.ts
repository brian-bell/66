import assert from "node:assert/strict";
import { test } from "node:test";
import { upcomingOccurrences } from "../src/routine-recurrence.ts";

const zone = "America/New_York";

test("weekday preview wraps to Monday and keeps the local time through DST", () => {
  assert.deepEqual(
    upcomingOccurrences({ weekdays: [1, 2, 3, 4, 5], localTime: "08:00" }, zone, new Date("2026-03-06T12:00:00Z"), 3),
    ["2026-03-06T13:00:00Z", "2026-03-09T12:00:00Z", "2026-03-10T12:00:00Z"],
  );
});

test("a skipped local time runs at the start of the next valid hour", () => {
  assert.deepEqual(upcomingOccurrences({ weekdays: [7], localTime: "02:30" }, zone, new Date("2026-03-08T00:00:00Z"), 2),
    ["2026-03-08T07:00:00Z", "2026-03-15T06:30:00Z"]);
});

test("a repeated local hour uses its first occurrence and never repeats that day", () => {
  const schedule = { weekdays: [7], localTime: "01:30" };
  assert.deepEqual(upcomingOccurrences(schedule, zone, new Date("2026-11-01T04:00:00Z"), 1), ["2026-11-01T05:30:00Z"]);
  assert.deepEqual(upcomingOccurrences(schedule, zone, new Date("2026-11-01T05:30:00Z"), 1), ["2026-11-08T06:30:00Z"]);
});
