import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { openBriefings } from "../src/briefings.ts";
import { gitHubFixture } from "./fixtures/github.ts";
import { openPiSession } from "../src/pi-session.ts";

test("a scheduled briefing’s persisted Pi summary is reconciled when 66 stops before saving its result", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-summary-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const piPath = join(directory, "pi.sqlite");
  let now = new Date("2026-12-26T07:00:00Z");
  const github = gitHubFixture(join(directory, "github.pem"));
  const config = {
    now: () => now, github: github.credentials, fetch: async () => new Response(null, { status: 403 }),
    path: piPath + ".host.sqlite", keyPath: join(directory, "google.key"), redirectUri: "http://127.0.0.1:3066",
  };
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const summary = "Calendar, Gmail, and GitHub were unavailable. ".repeat(50) + "End of briefing.";
  faux.setResponses([fauxAssistantMessage(summary)]);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const reachedPi = Promise.withResolvers<void>();
  const session = await openPiSession(piPath, models, model);
  const first = openBriefings({
    ...config,
    summarize: async (run, signal) => {
      const text = await session.summarizeBriefing(run, signal);
      const stopped = new Promise<string>((resolve) => signal.addEventListener("abort", () => resolve(text), { once: true }));
      reachedPi.resolve();
      return stopped;
    },
  });
  let threadId: number;
  let requestId: string;
  try {
    session.resume();
    first.saveSettings({ calendarIds: ["primary"], timeZone: "UTC" });
    first.saveGitHubSettings({ login: "owner", teams: [] });
    const schedule = { weekdays: [6], localTime: "08:00" };
    first.routine.save(schedule, first.routine.preview(schedule).version, false);
    first.routine.save(schedule, first.routine.preview(schedule).version, true);
    threadId = await session.routineThread(first.routine.configuration());
    first.routine.attachConversation(threadId);
    now = new Date("2026-12-26T08:00:20Z");
    first.checkSchedule();
    requestId = first.activity()[0]!.requestId;
    await Promise.race([
      reachedPi.promise,
      setTimeout(2000, undefined, { ref: false }).then(() => assert.fail("Pi did not produce the summary")),
    ]);
    const run = first.completedRun(threadId, requestId);
    assert.equal(run?.calendar.status, "unavailable");
    assert.equal(run?.summary?.status, "pending");
    assert.equal((await session.listThreads()).conversations.length, 2);
  } finally {
    await first.close();
    await session.close();
  }

  const restored = await openPiSession(piPath, models, model);
  const second = openBriefings({ ...config, summarize: restored.summarizeBriefing });
  try {
    restored.resume();
    second.resume();
    for (let retry = 0; retry < 100 && second.completedRun(threadId, requestId)?.summary?.status === "pending"; retry++) {
      await setTimeout(10);
    }
    assert.deepEqual(second.completedRun(threadId, requestId)?.summary, {
      status: "ready", text: summary,
    });
    assert.equal(faux.state.callCount, 1);
    assert.equal(second.list(threadId).length, 1);
    assert.equal(second.activity().length, 1);
    assert.ok(second.activity()[0]?.scheduledAt);
    assert.equal((await restored.listThreads()).conversations.length, 2);

    const failedId = randomUUID();
    faux.setResponses([fauxAssistantMessage("")]);
    second.start(failedId, threadId);
    for (let retry = 0; retry < 100 && second.completedRun(threadId, failedId)?.summary?.status !== "failed"; retry++) {
      await setTimeout(10);
    }
    const failed = second.completedRun(threadId, failedId);
    assert.equal(failed?.summary?.status, "failed");
    assert.equal(failed?.calendar.status, "unavailable");
    assert.equal(failed?.gmail?.status, "unavailable");
    assert.equal(failed?.github?.status, "unavailable");
  } finally {
    await second.close();
    await restored.close();
  }
});

test("custom summaries get earlier completed digests from the same routine conversation", async () => {
  const service = openBriefings({
    path: ":memory:", keyPath: "unused", redirectUri: "http://127.0.0.1:3066",
    now: () => new Date("2026-12-26T08:00:00Z"),
    async summarize(run, _signal, prior) {
      assert.deepEqual(prior, run.requestId === "second" ? [{ date: "2026-12-26", text: "first" }] : []);
      return run.requestId;
    },
  });
  const custom = { name: "Weekly digest", sourceIds: [], timeZone: "UTC", instructions: "Skip previously reported items." };
  try {
    for (const [requestId, conversationId] of [["first", 1], ["other", 2], ["second", 1]] as const) {
      service.start(requestId, conversationId, undefined, custom);
      for (let attempt = 0; attempt < 100 && service.completedRun(conversationId, requestId)?.summary?.status !== "ready"; attempt++) {
        await setTimeout(10);
      }
      assert.deepEqual(service.completedRun(conversationId, requestId)?.summary, { status: "ready", text: requestId });
    }
  } finally {
    await service.close();
  }
});
