import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import { openPiSession, type PiSession } from "../src/pi-session.ts";
import type { SkillWeb } from "../src/skills/abilities.ts";
import { skillOffer } from "../src/skills/invoking.ts";
import { SkillAnswer, SkillConflict } from "../src/skills/runner.ts";
import { citedReport } from "../src/skills/citations.ts";
import { readWebPage } from "../src/public-web.ts";
import { followupReport, releasesUrl, researchFollowup, researchNote, researchQuestion, researchReport,
  scheduleExcerpt, scheduleUrl } from "./fixtures/research.ts";

const useTools = (calls: ReturnType<typeof fauxToolCall> | ReturnType<typeof fauxToolCall>[]) =>
  fauxAssistantMessage(calls, { stopReason: "toolUse" });
const offer = () => useTools(fauxToolCall("run_skill", { skillId: "deep-research" }));
const read = (url: string, id = "schedule") => fauxToolCall("read_page", { url }, { id });
const search = (query: string, id = "search") => fauxToolCall("web_search", { query }, { id });
const schedulePage: SkillWeb["read"] = async (url, signal) => (await readWebPage(url, signal,
  async () => ["185.199.108.133"], async () => ({ status: 200, contentType: "application/json", text: scheduleExcerpt }))).page;

async function setup(t: TestContext, web: SkillWeb = {}) {
  const folder = await mkdtemp(join(tmpdir(), "66-skill-"));
  const path = join(folder, "pi.sqlite");
  const models = createModels();
  const faux = fauxProvider({ models: [{ id: "research-fixture", contextWindow: 16_384 }], tokensPerSecond: 0 });
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  let session: PiSession | undefined;
  async function open() { return session = await openPiSession(path, models, model, undefined, undefined, undefined, undefined, web); }
  async function close() { await session?.close(); session = undefined; }
  t.after(async () => { await close(); await rm(folder, { recursive: true, force: true }); });
  return { faux, session: await open(), close, open };
}

async function makeOffer(session: PiSession, question = researchQuestion) {
  const submitted = await session.submit(question, crypto.randomUUID());
  await submitted.wait(BACKGROUND_CONTEXT);
  const watch = await session.watch();
  try {
    const entry = watch.value.entries.findLast(skillOffer);
    assert.ok(entry, `Missing skill offer in ${JSON.stringify(watch.value.entries)}`);
    return entry.id;
  } finally { await watch.stop(); }
}

async function reportIn(session: PiSession, id: number, initial = true) {
  const thread = await session.getThread(id);
  assert.ok(thread);
  const watch = await thread.watch();
  const match = (entries: typeof watch.value.entries) => entries.findLast((entry) => SkillAnswer.is(entry) && entry.data.initial === initial);
  try {
    const entry = match(watch.value.entries) ?? await new Promise<NonNullable<ReturnType<typeof match>>>((resolve, reject) => {
      const timeout = globalThis.setTimeout(() => reject(new Error("No report arrived")), 6_000);
      watch.start(async (call) => {
        if (call.kind !== "value") return;
        const entry = match(call.value.entries);
        if (entry) { clearTimeout(timeout); resolve(entry); }
      });
    });
    assert.ok(SkillAnswer.is(entry));
    return entry.data.report;
  } finally { await watch.stop(); }
}

test("approved skills plan: Start is idempotent, a second run is refused and Stop frees the runner", { timeout: 12_000 }, async (t) => {
  const entered = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const { faux, session } = await setup(t, { search: async (_query, signal) => {
    entered.resolve();
    await setTimeout(60_000, undefined, { signal }).catch(() => { cancelled.resolve(); });
    return [];
  } });
  faux.setResponses([offer(), offer(), useTools(search("Node.js 24 LTS schedule"))]);
  const first = await makeOffer(session);
  const second = await makeOffer(session, "Research the Node.js 26 release schedule in depth.");
  assert.equal(faux.state.callCount, 2);
  assert.equal((await session.skills.card(session.conversationId, first))?.run, undefined);
  const [a, b] = await Promise.all([session.skills.start(session.conversationId, first), session.skills.start(session.conversationId, first)]);
  assert.ok(a?.run && b?.run);
  const id = a.run.conversationId;
  assert.equal(b.run.conversationId, id);
  assert.notEqual(id, session.conversationId);
  await entered.promise;
  await assert.rejects(session.skills.start(session.conversationId, second), (error) =>
    error instanceof SkillConflict && error.message === "Another skill run is already in progress.");
  assert.equal((await session.skills.current(id))?.progress, "Searching 1 of 8");
  faux.appendResponses([fauxAssistantMessage("The original conversation can still answer.")]);
  const chatTurn = await session.submit("Can I keep chatting while the research runs?", crypto.randomUUID());
  assert.equal((await chatTurn.wait(BACKGROUND_CONTEXT)).status, "done");
  await session.skills.stop(id, true);
  await cancelled.promise;
  faux.appendResponses([fauxAssistantMessage(researchReport)]);
  const next = await session.skills.start(session.conversationId, second);
  assert.ok(next?.run && next.run.conversationId !== id);
  await reportIn(session, next.run.conversationId);
  assert.equal((await session.skills.current(id))?.status, "stopped");
});

test("approved skills plan: search and page reservations cannot exceed their caps even in one parallel tool round", { timeout: 12_000 }, async (t) => {
  const queries: string[] = [];
  const pages: string[] = [];
  const { faux, session } = await setup(t, { search: async (query) => {
    queries.push(query);
    return [{ url: scheduleUrl, title: "Node.js Release Working Group", description: "The Node.js release schedule." }];
  }, read: async (url, signal) => {
    pages.push(url);
    return schedulePage(url, signal);
  } });
  faux.setResponses([offer(), useTools([
    ...Array.from({ length: 8 }, (_, i) => search(`Node.js ${18 + i} LTS schedule`, `search-${i}`)),
    ...Array.from({ length: 12 }, (_, i) => read(scheduleUrl, `read-${i}`)),
    search("Node.js 26 LTS schedule", "search-over"), read(scheduleUrl, "read-over"),
  ]), ...Array.from({ length: 12 }, () => fauxAssistantMessage(researchNote)), fauxAssistantMessage(researchReport)]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.equal(report.partial, true);
  assert.equal(queries.length, 8);
  assert.equal(pages.length, 12);
  assert.match(report.markdown, /\[1\]\(<https:\/\/raw\.githubusercontent\.com/);
  assert.doesNotMatch(report.markdown, /\]\(<https:\/\/nodejs\.org/);
});

test("approved skills plan: reopening during a page read preserves sources and the same run accepts a cited follow-up", { timeout: 16_000 }, async (t) => {
  const reading = Promise.withResolvers<void>();
  const { faux, session, close, open } = await setup(t, { search: async () => [], read: async (url, signal) => {
    if (url === scheduleUrl) return schedulePage(url, signal);
    assert.equal(url, releasesUrl);
    reading.resolve();
    await setTimeout(60_000, undefined, { signal });
    return { url, status: "unavailable", reason: "unreachable" };
  } });
  faux.setResponses([offer(), useTools(read(scheduleUrl)), fauxAssistantMessage(researchNote),
    useTools(read(releasesUrl, "overview")), fauxAssistantMessage(researchReport),
    (request) => {
      assert.deepEqual(request.messages.flatMap((message) => message.role === "system"
        ? (message.toolsAdded ?? []).map(({ name }) => name) : []).sort(), ["read_page", "web_search"]);
      assert.match(JSON.stringify(request), /Krypton|support ends April 30, 2028/);
      return fauxAssistantMessage(followupReport);
    }]);
  const entry = await makeOffer(session);
  const started = await session.skills.start(session.conversationId, entry);
  assert.ok(started?.run);
  const id = started.run.conversationId;
  await reading.promise;
  await close();
  const reopened = await open();
  assert.deepEqual(await reopened.skills.current(id), { conversationId: id, status: "running", progress: "Reading 2 of 12" });
  reopened.resume();
  const report = await reportIn(reopened, id);
  assert.deepEqual(report.sources, [{ number: 1, url: scheduleUrl, title: "raw.githubusercontent.com" }]);
  assert.deepEqual(report.unread, [{ url: releasesUrl, reason: "interrupted" }]);
  assert.match(report.markdown, /Node\.js 24 is an LTS release supported through April 30, 2028/);
  assert.doesNotMatch(report.markdown, /https:\/\/nodejs\.org/);
  assert.equal((await reopened.skills.start(reopened.conversationId, entry))?.run?.conversationId, id);
  const thread = await reopened.getThread(id);
  assert.equal((await thread?.describe())?.kind, "skill");
  const turnId = crypto.randomUUID();
  await thread?.submit(researchFollowup, turnId);
  assert.match((await reportIn(reopened, id, false)).markdown, /Maintenance support begins on October 20, 2026/);
  await thread?.submit(researchFollowup, turnId);
  assert.equal(faux.getPendingResponseCount(), 0);
});

test("approved skills plan: only read pages can appear as inline, reference or bare links in the report", () => {
  const report = citedReport(`Supported through April 2028. [schedule][official]\n\n[unread](${releasesUrl}) ${releasesUrl}\n\n[official]: ${scheduleUrl}\n\n<a href="${releasesUrl}">Unread link</a>`,
    [{ number: 1, title: "Release schedule", url: scheduleUrl }], [], false);
  assert.match(report.markdown, /\[1\]\(<https:\/\/raw\.githubusercontent\.com/);
  assert.doesNotMatch(report.markdown, /nodejs\.org|<a href=/);
  assert.equal(report.summary, "Supported through April 2028.");
});

test("approved skills plan: the turn cap reserves the last turn for a partial report with no tools", { timeout: 12_000 }, async (t) => {
  const { faux, session } = await setup(t, { search: async () => [], read: schedulePage });
  const rounds = [
    ...Array.from({ length: 7 }, (_, i) => [useTools(search(`Node.js ${18 + i} LTS schedule`))]),
    ...Array.from({ length: 12 }, () => [useTools(read(scheduleUrl)), fauxAssistantMessage(researchNote)]),
  ].flat();
  faux.setResponses([offer(), ...rounds, (request) => {
    assert.deepEqual(request.messages.flatMap((message) => message.role === "system" ? message.toolsAdded ?? [] : []), []);
    assert.match(JSON.stringify(request), /The research was cut short/);
    return fauxAssistantMessage(researchReport);
  }]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.equal(report.partial, true);
  assert.match(report.markdown, /supported through April 30, 2028/);
  assert.equal(faux.getPendingResponseCount(), 0);
});

test("approved skills plan: crossing the wall-clock limit blocks the pending web request", { timeout: 12_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-04-30T12:00:00Z") });
  const queries: string[] = [];
  const { faux, session } = await setup(t, { search: async (query) => { queries.push(query); return []; }, read: schedulePage });
  faux.setResponses([offer(), useTools(read(scheduleUrl)), fauxAssistantMessage(researchNote), () => {
    t.mock.timers.tick(10 * 60_000);
    return useTools(search("Node.js 24 LTS schedule"));
  }]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.deepEqual(queries, []);
  assert.equal(report.partial, true);
  assert.equal(report.sources[0]?.url, scheduleUrl);
  assert.match(report.markdown, /Maintenance begins October 20, 2026/);
  assert.equal(faux.state.callCount, 4);
});


test("approved skills plan: read_page keeps at most 1,200 characters of a model extract", { timeout: 12_000 }, async (t) => {
  const recorded = await readFile(new URL("./fixtures/node-release-schedule.json", import.meta.url), "utf8");
  const { faux, session } = await setup(t, { search: async () => [], read: async (url, signal) => (await readWebPage(url, signal,
    async () => ["185.199.108.133"], async () => ({ status: 200, contentType: "application/json", text: recorded }))).page });
  faux.setResponses([offer(), useTools(read(scheduleUrl)), fauxAssistantMessage(recorded), (request) => {
    const reading = request.messages.find((message) => message.role === "toolResult" && message.toolName === "read_page");
    const text = reading?.role === "toolResult" ? reading.content.find((content) => content.type === "text")?.text : undefined;
    assert.ok(text);
    assert.equal(JSON.parse(text).untrustedExtract, recorded.slice(0, 1_200));
    return fauxAssistantMessage(researchReport);
  }]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.equal(report.partial, false);
  assert.equal(report.sources[0]?.url, scheduleUrl);
});

test("the approved owner profile stays in chat and out of a skill run and its follow-up", async (t) => {
  const { faux, session } = await setup(t, { search: async () => [], read: schedulePage });
  const profile = "Keep Friday afternoons open for my writing group.";
  await session.saveOwnerProfile(profile);
  const prompts: string[] = [];
  faux.setResponses([
    ({ messages }) => { prompts.push(getCurrentSystemPrompt(messages)); return offer(); },
    ({ messages }) => { prompts.push(getCurrentSystemPrompt(messages)); return useTools(read(scheduleUrl)); },
    fauxAssistantMessage(researchNote),
    fauxAssistantMessage(researchReport),
    ({ messages }) => { prompts.push(getCurrentSystemPrompt(messages)); return fauxAssistantMessage(followupReport); },
  ]);
  const entryId = await makeOffer(session);
  const started = await session.skills.start(session.conversationId, entryId);
  assert.ok(started?.run);
  const id = started.run.conversationId;
  await reportIn(session, id);
  const thread = await session.getThread(id);
  assert.ok(thread);
  await thread.submit(researchFollowup, crypto.randomUUID());
  await reportIn(session, id, false);

  assert.equal(prompts.length, 3);
  assert.ok(prompts[0]?.startsWith("<owner_profile>"));
  assert.ok(prompts[0]?.includes(profile));
  for (const prompt of prompts.slice(1)) {
    assert.match(prompt, /<instructions>/);
    assert.doesNotMatch(prompt, /owner_profile|Friday afternoons/);
  }
});
