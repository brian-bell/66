import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import type { CompletedBriefing } from "../src/briefing-context.ts";
import type { SummaryProfilePolicy } from "../src/briefing-summary-profile.ts";
import { openBriefings } from "../src/briefings.ts";
import { openPiSession } from "../src/pi-session.ts";
import { scheduleExcerpt, scheduleUrl } from "./fixtures/research.ts";

const calendar = {
  status: "available", coverage: [{ calendarId: "primary", status: "available" }], conflictIds: [],
  nextEventId: "design-review", events: [
    { id: "design-review", title: "Design review", start: "2026-12-28T14:00:00Z", end: "2026-12-28T14:30:00Z", allDay: false },
  ],
} satisfies CompletedBriefing["calendar"];
const morning = {
  status: "completed", requestId: "monday-briefing", conversationId: 1, requestedAt: "2026-12-28T13:00:00Z",
  date: "2026-12-28", timeZone: "America/New_York", calendar,
} satisfies CompletedBriefing;
const reporting = "Start with a Releases heading and list only dated changes.";
const custom = {
  ...morning, requestId: "weekly-releases", routineName: "Runtime releases", instructions: reporting,
  web: [{ url: scheduleUrl, status: "available", title: "Node.js release schedule", excerpt: scheduleExcerpt }],
} satisfies CompletedBriefing;
const meeting = "Design review is at 9 AM.";
const release = "The schedule lists April 30, 2028 as the end of support for Node.js 24.";

async function fixture(t: TestContext, policy?: SummaryProfilePolicy, contextWindow?: number) {
  const directory = await mkdtemp(join(tmpdir(), "66-summary-profile-"));
  const faux = fauxProvider({ models: [{ id: "summary-fixture", contextWindow }], tokensPerSecond: 0 });
  const models = createModels();
  models.setProvider(faux.provider);
  const path = join(directory, "pi.sqlite");
  const open = () => openPiSession(path, models, { provider: faux.provider.id, modelId: faux.getModel().id },
    undefined, undefined, undefined, undefined, undefined, policy);
  let session = await open();
  t.after(async () => {
    await session.close();
    await rm(directory, { recursive: true, force: true });
  });
  session.resume();
  const requests: { system: string; user: string; roles: string[] }[] = [];
  function respond(...answers: string[]) {
    faux.setResponses(answers.map<FauxResponseFactory>((answer) => ({ messages }) => {
      const user = messages.find((message) => message.role === "user")?.content;
      assert.equal(typeof user, "string");
      requests.push({ system: getCurrentSystemPrompt(messages), user: String(user), roles: messages.map(({ role }) => role) });
      return fauxAssistantMessage(answer);
    }));
  }
  return {
    directory, requests, respond,
    save: (profile: string) => session.saveOwnerProfile(profile),
    summarize: (run: CompletedBriefing, ...digests: { date: string; text: string }[]) =>
      session.summarizeBriefing(run, new AbortController().signal, digests),
    async restart() {
      await session.close();
      session = await open();
      session.resume();
    },
  };
}

test("66-6: reporting instructions follow the profile, and only relevance includes goal links", async (t) => {
  const { respond, save, summarize, requests } = await fixture(t, { use: "relevance", scope: "all" });
  respond(release);
  const profile = "I am moving the staging fleet to long-term support runtimes.";
  await save(profile);
  await summarize(custom);
  const [request] = requests;
  assert.ok(request);
  assert.ok(request.system.includes("You may say that a supplied finding relates to a goal the profile names. Say it relates; never state it as fact."));
  assert.ok(request.system.includes(`${profile}\n</owner_profile>\n\n<instructions>`));
  assert.equal(JSON.parse(request.user).reportingInstructions, reporting);
});

test("66-6: morning scope admits only morning runs without reporting instructions", async (t) => {
  const { respond, save, summarize, requests } = await fixture(t, { use: "form", scope: "morning" });
  respond(meeting, release, release, meeting);
  await save("Show meeting titles and their local times.");
  await summarize(morning);
  await summarize(custom);
  await summarize({ ...custom, requestId: "releases-default-format", instructions: undefined });
  await summarize({ ...morning, requestId: "morning-with-instructions", instructions: reporting });
  assert.deepEqual(requests.map(({ system }) => system.startsWith("<owner_profile>")), [true, false, false, false]);
});

test("66-6: when a web digest needs the output reserve it omits only the profile", async (t) => {
  const { respond, save, summarize, requests } = await fixture(t, undefined, 4_900);
  respond(meeting, release);
  await save("## How I talk and write\nLead with the next event, use local times and name overlapping meetings.\n"
    + "## What I'm working toward\nI'm coordinating our team's move to long-term support releases. Lead with maintenance and support deadlines.\n"
    + "## How I want 66 to help\nUse the product or project name instead of vague references. Prefer a compact paragraph to a long list.");
  await summarize(morning);
  const prior = [
    { date: "2026-11-30", text: "The platform team moved staging to Node.js 24. Production is still on Node.js 22, which is in Maintenance LTS." },
    { date: "2026-12-07", text: "The platform team found no new runtime release. Some workloads still use the older test runner, which depends on Node.js 22." },
    { date: "2026-12-14", text: "The Node.js schedule shows Node.js 24 in Maintenance LTS. Its end-of-support date remains April 30, 2028." },
    { date: "2026-12-21", text: "The runtime team published December security updates. The package owner confirmed that the updated dependency supports Node.js 24." },
  ];
  await summarize(custom, ...prior);
  assert.deepEqual(requests.map(({ system }) => system.startsWith("<owner_profile>")), [true, false]);
  assert.deepEqual(JSON.parse(requests[1]!.user).priorDigests, prior);
  assert.equal(JSON.parse(requests[1]!.user).web[0].excerpt, scheduleExcerpt);
});

test("66-6: an eight-word profile echo regenerates once without the profile or rejected answer", async (t) => {
  const { respond, save, summarize, requests, restart } = await fixture(t);
  await save("Keep Tuesday afternoons free for uninterrupted bench calibration work.");
  const nearMatch = `${meeting} Keep Tuesday afternoons free for uninterrupted bench.`;
  respond(nearMatch, "Keep Tuesday afternoons free for uninterrupted bench calibration, but the review comes first.", meeting);
  assert.equal(await summarize({ ...morning, requestId: "seven-word-echo" }), nearMatch);
  assert.equal(await summarize(morning), meeting);
  assert.deepEqual(requests.map(({ system }) => system.startsWith("<owner_profile>")), [true, true, false]);
  assert.equal(requests[2]?.system, requests[1]!.system.split("</owner_profile>\n\n")[1]);
  assert.equal(requests[2]?.user, requests[1]!.user);
  assert.deepEqual(requests[2]?.roles, ["system", "user"]);
  await restart();
  assert.equal(await summarize(morning), meeting);
  assert.equal(requests.length, 3);
});

test("66-6: a pending summary that starts after reopening reads the profile saved before restart", { timeout: 5_000 }, async (t) => {
  const { directory, respond, save, summarize, requests, restart } = await fixture(t);
  const config = { path: join(directory, "host.sqlite"), keyPath: join(directory, "google.key"), redirectUri: "http://127.0.0.1:3066" };
  const pending = Promise.withResolvers<void>();
  const first = openBriefings({ ...config, summarize: (_run, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    pending.resolve();
  }) });
  try {
    await save("Keep weekday times in 24-hour format.");
    first.start(morning.requestId, morning.conversationId);
    await pending.promise;
    assert.equal(first.completedRun(morning.conversationId, morning.requestId)?.summary?.status, "pending");
    await save("Use local times and lead with maintenance releases.");
  } finally {
    await first.close();
  }
  await restart();
  const ready = Promise.withResolvers<string>();
  respond("Calendar, Gmail, and GitHub are unavailable.");
  const restored = openBriefings({ ...config, async summarize(run) {
    try {
      const text = await summarize(run);
      ready.resolve(text);
      return text;
    } catch (error) {
      ready.reject(error);
      throw error;
    }
  } });
  try {
    restored.resume();
    assert.equal(await ready.promise, "Calendar, Gmail, and GitHub are unavailable.");
    assert.match(requests[0]?.system ?? "", /Use local times and lead with maintenance releases\./);
    assert.doesNotMatch(requests[0]?.system ?? "", /24-hour format/);
  } finally {
    await restored.close();
  }
});
