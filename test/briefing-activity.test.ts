import assert from "node:assert/strict";
import { test } from "node:test";
import type { BriefingRun } from "../shared/contracts/briefing.ts";
import { briefingActivity } from "../src/briefing-activity.ts";

test("briefing activity distinguishes empty results, outages, and a pending summary", () => {
  const run = {
    requestId: "954cd0b6-31b1-47b7-972f-f096ef562ede",
    conversationId: 1,
    requestedAt: "2026-10-23T08:00:00.000Z",
    date: "2026-10-23",
    timeZone: "UTC",
    status: "completed",
    calendar: { status: "available", events: [], conflictIds: [], coverage: [] },
    gmail: { status: "available", query: "is:unread", candidates: [] },
  } satisfies BriefingRun;

  assert.equal(briefingActivity(run).status, "succeeded");
  assert.equal(briefingActivity({ ...run, summary: { status: "pending" } }).status, "running");
  const unavailable = { ...run, gmail: { ...run.gmail, status: "unavailable", reason: "unavailable" } } satisfies BriefingRun;
  const activity = briefingActivity(unavailable);
  assert.equal(activity.status, "partial");
  assert.equal(activity.reason, "Gmail unavailable");
  assert.equal("gmail" in activity, false);
});
