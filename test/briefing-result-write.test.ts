import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import type { BriefingRun } from "../shared/contracts/briefing.ts";
import type { RoutineDraft } from "../shared/contracts/routine.ts";
import { openBriefings } from "../src/briefings.ts";
import { researchNote, scheduleExcerpt, scheduleUrl } from "./fixtures/research.ts";

const conversationId = 42;
const completion = "json_extract(OLD.value, '$.status') = 'running' AND json_extract(NEW.value, '$.status') = 'completed'";
const summary = "json_extract(NEW.value, '$.summary.status') = 'ready'";

async function acceptScheduledBriefing(t: TestContext, predicate: string, rejectedAttempts: number) {
  const directory = await mkdtemp(join(tmpdir(), "66-result-write-"));
  const path = join(directory, "host.sqlite");
  let now = new Date("2026-12-26T07:59:00Z");
  const reads: string[] = [];
  const summaries: string[] = [];
  const service = openBriefings({
    path, keyPath: join(directory, "google.key"), redirectUri: "http://127.0.0.1:3066",
    now: () => now,
    async readWebSource(url) {
      reads.push(url);
      return { url, status: "available", excerpt: scheduleExcerpt };
    },
    async summarize(run) {
      summaries.push(run.web?.[0]?.excerpt ?? "");
      return researchNote;
    },
  });
  const sqlite = new DatabaseSync(path);
  t.after(async () => {
    sqlite.close();
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });
  // FAIL retains the trigger's audit row while rejecting the briefing update.
  sqlite.exec(`
    CREATE TABLE result_write_attempts (attempt INTEGER PRIMARY KEY);
    CREATE TRIGGER fault_result_write BEFORE UPDATE OF value ON briefing_runs WHEN ${predicate}
    BEGIN
      INSERT INTO result_write_attempts VALUES (NULL);
      SELECT CASE WHEN (SELECT count(*) FROM result_write_attempts) <= ${rejectedAttempts}
        THEN RAISE(FAIL, 'briefing result write rejected') END;
    END
  `);
  const id = randomUUID();
  const draft: RoutineDraft = {
    type: "briefing", name: "Node.js release notes", schedule: { weekdays: [6], localTime: "08:00" },
    timeZone: "UTC", sourceIds: [], webSources: [{ url: scheduleUrl, verification: { status: "readable", checkedAt: now.toISOString() } }],
  };
  const preview = service.routines.previewDraft(draft, id, 0);
  service.routines.createFromDraft(id, draft, 0, preview.version, true);
  service.routines.forId(id)!.attachConversation(conversationId);
  now = new Date("2026-12-26T08:00:00Z");
  service.checkSchedule();
  const [accepted] = service.activity();
  assert.equal(accepted?.status, "running");
  const { requestId } = accepted;
  return {
    service, requestId, reads, summaries, status: () => service.status(now.getTime()),
    attempts: () => sqlite.prepare("SELECT count(*) AS count FROM result_write_attempts").get()?.count,
    persisted: () => JSON.parse(String(sqlite.prepare("SELECT value FROM briefing_runs WHERE request_id = ?").get(requestId)?.value)) as BriefingRun,
    async waitForEnd() {
      const deadline = performance.now() + 2_000;
      while (service.activity()[0]?.status === "running" && performance.now() < deadline) await setTimeout(10);
      const run = service.getRun(conversationId, requestId);
      assert.ok(run);
      return run;
    },
  };
}

// 66-16 item 7: an accepted run must finish or show failure without restarting or rereading its sources.
test("a rejected completion write retries the scheduled result in place", async (t) => {
  const run = await acceptScheduledBriefing(t, completion, 1);
  const result = await run.waitForEnd();
  assert.equal(result.status, "completed");
  assert.deepEqual(result.summary, { status: "ready", text: researchNote });
  assert.equal(run.attempts(), 2);
  assert.deepEqual(run.persisted(), result);
  run.service.checkSchedule();
  assert.deepEqual(run.service.start(run.requestId, conversationId), result);
  assert.deepEqual(run.service.activity().map(({ requestId, status }) => ({ requestId, status })), [
    { requestId: run.requestId, status: "succeeded" },
  ]);
  assert.deepEqual(run.reads, [scheduleUrl]);
  assert.deepEqual(run.summaries, [scheduleExcerpt]);
});

test("exhausted completion retries save a failed run instead of starting another collection", async (t) => {
  const run = await acceptScheduledBriefing(t, completion, 10);
  const result = await run.waitForEnd();
  assert.equal(result.status, "failed");
  assert.equal(run.attempts(), 3);
  assert.deepEqual(run.persisted(), result);
  assert.equal(run.service.activity()[0]?.status, "failed");
  assert.partialDeepStrictEqual(run.status(), { outcome: "failed", reason: "run_failed" });
  assert.deepEqual(run.reads, [scheduleUrl]);
  assert.deepEqual(run.summaries, []);
});

test("a rejected failure write still exposes the failed run in the same process", async (t) => {
  const run = await acceptScheduledBriefing(t, `(${completion}) OR json_extract(NEW.value, '$.status') = 'failed'`, 10);
  const result = await run.waitForEnd();
  assert.equal(result.status, "failed");
  assert.equal(run.attempts(), 4);
  assert.equal(run.persisted().status, "running");
  run.service.resume();
  assert.deepEqual(run.service.start(run.requestId, conversationId), result);
  assert.deepEqual(run.service.list(conversationId), [result]);
  assert.equal(run.service.activity()[0]?.status, "failed");
  assert.partialDeepStrictEqual(run.status(), { outcome: "failed", reason: "run_failed" });
  assert.deepEqual(run.reads, [scheduleUrl]);
  assert.deepEqual(run.summaries, []);
});

test("a rejected summary write retries the saved text without generating it again", async (t) => {
  const run = await acceptScheduledBriefing(t, summary, 1);
  const result = await run.waitForEnd();
  assert.equal(result.status, "completed");
  assert.deepEqual(result.summary, { status: "ready", text: researchNote });
  assert.equal(run.attempts(), 2);
  assert.deepEqual(run.persisted(), result);
  assert.deepEqual(run.reads, [scheduleUrl]);
  assert.deepEqual(run.summaries, [scheduleExcerpt]);
});

test("exhausted summary retries keep the sources available and mark the summary unavailable", async (t) => {
  const run = await acceptScheduledBriefing(t, summary, 10);
  const result = await run.waitForEnd();
  assert.equal(result.status, "completed");
  assert.deepEqual(result.summary, { status: "failed" });
  assert.equal(run.attempts(), 3);
  assert.deepEqual(run.service.completedRun(conversationId), result);
  assert.equal(result.web?.[0]?.excerpt, scheduleExcerpt);
  assert.equal(run.service.activity()[0]?.status, "partial");
  assert.partialDeepStrictEqual(run.status(), { outcome: "partial", reason: "run_partial" });
  assert.equal(run.service.activity()[0]?.reason, "AI summary unavailable");
  assert.deepEqual(run.reads, [scheduleUrl]);
  assert.deepEqual(run.summaries, [scheduleExcerpt]);
});
