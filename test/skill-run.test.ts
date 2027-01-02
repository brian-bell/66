import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createFauxCore, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { openPiSession, type PiSession } from "../src/pi-session.ts";
import { buildApp } from "../src/app.ts";
import type { SkillWeb } from "../src/skills/abilities.ts";
import { skillOffer } from "../src/skills/invoking.ts";
import { SkillAnswer, SkillConflict } from "../src/skills/runner.ts";
import { citedReport } from "../src/skills/citations.ts";
import { firstPages, nflClock, nflExtract, nflPages, nflPlan, nflQuestion, nflRead, nflReport, refusedPages, replacement, stalePages } from "./fixtures/nfl-research.ts";
import { readWebPage } from "../src/public-web.ts";
import { followupReport, releasesUrl, researchFollowup, researchQuestion, researchReport, scheduleExtract, schedulePlan,
  scheduleExcerpt, scheduleUrl } from "./fixtures/research.ts";

const useTools = (calls: ReturnType<typeof fauxToolCall> | ReturnType<typeof fauxToolCall>[]) =>
  fauxAssistantMessage(calls, { stopReason: "toolUse" });
const defaultBrief = `${researchQuestion} Use only raw.githubusercontent.com.`;
const scheduleQuery = "Node.js 24 LTS schedule";
const offer = (brief = defaultBrief, queries = [scheduleQuery], urls = [scheduleUrl, releasesUrl]) =>
  useTools(fauxToolCall("run_skill", { skillId: "deep-research", brief, queries, urls }));
const read = (url: string, id = "schedule") => fauxToolCall("read_page", { url }, { id });
const prepare = (plan: { scope: string; parts: string[]; singleSite?: string } = { ...schedulePlan, singleSite: "raw.githubusercontent.com" }) => useTools(fauxToolCall("plan_research", plan));
const search = (query: string, id = "search") => fauxToolCall("web_search", { query }, { id });
const schedulePage: SkillWeb["read"] = async (url, signal) => (await readWebPage(url, signal,
  async () => ["185.199.108.133"], async () => ({ status: 200, contentType: "application/json", text: scheduleExcerpt }))).page;

async function setup(t: TestContext, web: SkillWeb = {}, zone?: string,
  verify?: (input: { findings?: { text: string; passage: string }[]; untrustedReport?: string }) => unknown) {
  const folder = await mkdtemp(join(tmpdir(), "66-skill-"));
  const path = join(folder, "pi.sqlite");
  const models = createModels();
  const faux = fauxProvider({ models: [{ id: "research-fixture", contextWindow: 16_384 }], tokensPerSecond: 0 });
  const audit = createFauxCore({ api: faux.api, provider: faux.provider.id, tokensPerSecond: 0 });
  models.setProvider({ ...faux.provider, streamSimple(model, request, options) {
    const prompt = getCurrentSystemPrompt(request.messages);
    if (!prompt.startsWith("Verify extracted evidence") && !prompt.startsWith("Audit this draft research report")) {
      return faux.provider.streamSimple(model, request, options);
    }
    const input = JSON.parse(request.messages.at(-1)!.content as string);
    const response = verify?.(input) ?? (input.findings ? { supported: input.findings.map((_: unknown, index: number) => index) } : { supported: true });
    audit.appendResponses([fauxAssistantMessage(JSON.stringify(response))]);
    return audit.streamSimple(model, request, options);
  } });
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  let session: PiSession | undefined;
  async function open() { return session = await openPiSession(path, models, model, undefined, undefined, zone ? () => zone : undefined, undefined, web); }
  async function close() { await session?.close(); session = undefined; }
  t.after(async () => { await close(); await rm(folder, { recursive: true, force: true }); });
  return { faux, session: await open(), close, open, path };
}

async function makeOffer(session: PiSession, question = defaultBrief) {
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
  const { faux, session, path, close, open } = await setup(t, { search: async (_query, signal) => {
    entered.resolve();
    await setTimeout(60_000, undefined, { signal }).catch(() => { cancelled.resolve(); });
    return [];
  } });
  faux.setResponses([offer(), offer("Research the Node.js 26 release schedule in depth."), prepare(), useTools(search("Node.js 24 LTS schedule"))]);
  const first = await makeOffer(session);
  const second = await makeOffer(session, "Research the Node.js 26 release schedule in depth.");
  assert.equal(faux.state.callCount, 2);
  assert.equal((await session.skills.card(session.conversationId, first))?.run, undefined);
  const [a, b] = await Promise.all([session.skills.start(session.conversationId, first, 1), session.skills.start(session.conversationId, first, 1)]);
  assert.ok(a?.run && b?.run);
  const id = a.run.conversationId;
  assert.equal(b.run.conversationId, id);
  assert.notEqual(id, session.conversationId);
  await entered.promise;
  assert.partialDeepStrictEqual((await session.skills.status()), { outcome: "running", reason: "research_in_progress" });
  await assert.rejects(session.skills.start(session.conversationId, second, 1), (error) =>
    error instanceof SkillConflict && error.message === "Another skill run is already in progress.");
  assert.equal((await session.skills.current(id))?.progress, "Searching 1 of 8");
  faux.appendResponses([fauxAssistantMessage("The original conversation can still answer.")]);
  const chatTurn = await session.submit("Can I keep chatting while the research runs?", crypto.randomUUID());
  assert.equal((await chatTurn.wait(BACKGROUND_CONTEXT)).status, "done");
  await session.skills.stop(id, true);
  await cancelled.promise;
  assert.partialDeepStrictEqual((await session.skills.status()), { outcome: "stopped", reason: "research_stopped" });
  faux.appendResponses([prepare(), fauxAssistantMessage(researchReport), fauxAssistantMessage(researchReport), fauxAssistantMessage(researchReport)]);
  const next = await session.skills.start(session.conversationId, second, 1);
  assert.ok(next?.run && next.run.conversationId !== id);
  const partial = await reportIn(session, next.run.conversationId);
  assert.equal(partial.partial, true);
  assert.partialDeepStrictEqual((await session.skills.status()), { outcome: "partial", reason: "research_partial" });
  assert.equal((await session.skills.current(id))?.status, "stopped");
  await close();
  const db = new DatabaseSync(path);
  try {
    assert.equal(db.prepare(`UPDATE tasks SET record = json_set(record, '$.state.outcome', json(?))
      WHERE kind = '66.skill-work' AND conversation_id = ? AND status = 'terminal'`)
      .run(JSON.stringify({ status: "orphaned", reason: "missing_task" }), next.run.conversationId).changes, 1);
  } finally { db.close(); }
  assert.partialDeepStrictEqual((await (await open()).skills.status()), { outcome: "failed", reason: "research_failed" });
});

test("approved skills plan: excess searches in one round never reach the public search service", { timeout: 12_000 }, async (t) => {
  const queries: string[] = [];
  const { faux, session } = await setup(t, { search: async (query) => { queries.push(query); return []; }, read: schedulePage });
  const expected = ["Node.js 18 LTS", "Node.js 19 LTS", "Node.js 20 LTS", "Node.js 21 LTS", "Node.js 22 LTS", "Node.js 23 LTS", "Node.js 24 LTS", "Node.js 25 LTS"];
  faux.setResponses([offer(defaultBrief, expected), prepare(), useTools(read(scheduleUrl)), fauxAssistantMessage(scheduleExtract),
    useTools([...expected.map((query, i) => search(query, `search-${i}`)), search("Node.js 26 LTS", "search-over")]),
    (request) => {
      assert.deepEqual(getCurrentTools(request.messages), []);
      assert.match(JSON.stringify(request.messages), /Research limit reached/);
      return fauxAssistantMessage(researchReport);
    }]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.deepEqual(queries, expected);
  assert.equal(report.partial, false);
  assert.partialDeepStrictEqual((await session.skills.status()), { outcome: "success", reason: "research_completed" });
  assert.match(report.markdown, /supported through April 30, 2028/);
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
  faux.setResponses([offer(), prepare(), useTools(read(scheduleUrl)), fauxAssistantMessage(scheduleExtract),
    useTools(read(releasesUrl, "overview")), fauxAssistantMessage(researchReport),
    (request) => {
      assert.deepEqual(request.messages.flatMap((message) => message.role === "system"
        ? (message.toolsAdded ?? []).map(({ name }) => name) : []).sort(), ["plan_research", "read_page", "web_search"]);
      assert.match(JSON.stringify(request), /Krypton|support ends April 30, 2028/);
      return fauxAssistantMessage(followupReport);
    }]);
  const entry = await makeOffer(session);
  const started = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(started?.run);
  const id = started.run.conversationId;
  await reading.promise;
  await close();
  const reopened = await open();
  assert.deepEqual(await reopened.skills.current(id), { conversationId: id, status: "running", progress: "Reading for usable source 2 of 12" });
  reopened.resume();
  const report = await reportIn(reopened, id);
  assert.deepEqual(report.sources, [{ number: 1, url: scheduleUrl, title: "raw.githubusercontent.com" }]);
  assert.deepEqual(report.unread, [{ url: releasesUrl, reason: "interrupted", site: "nodejs.org" }]);
  assert.match(report.markdown, /Node\.js 24 is an LTS release supported through April 30, 2028/);
  assert.doesNotMatch(report.markdown, /https:\/\/nodejs\.org/);
  assert.equal((await reopened.skills.start(reopened.conversationId, entry, 1))?.run?.conversationId, id);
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

test("66-14: the model gets the reserved final turn in the same conversation with no tools", { timeout: 12_000 }, async (t) => {
  const { faux, session } = await setup(t, { search: async () => [], read: schedulePage });
  const repeated = Array.from({ length: 17 }, (_, i) => useTools(read(scheduleUrl, `reread-${i}`)));
  faux.setResponses([offer(), prepare(), useTools(read(scheduleUrl)), fauxAssistantMessage(scheduleExtract), ...repeated, (request) => {
    assert.deepEqual(getCurrentTools(request.messages), []);
    assert.match(JSON.stringify(request.messages), /untrustedFindings/);
    return fauxAssistantMessage(researchReport);
  }]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.equal(report.partial, false);
  assert.match(report.markdown, /supported through April 30, 2028/);
  assert.equal(faux.getPendingResponseCount(), 0);
});

test("66-14: the reserved time blocks web work before the wall-clock limit", { timeout: 12_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-04-30T12:00:00Z") });
  const queries: string[] = [];
  const { faux, session } = await setup(t, { search: async (query) => { queries.push(query); return []; }, read: schedulePage });
  faux.setResponses([offer(), prepare(), useTools(read(scheduleUrl)), fauxAssistantMessage(scheduleExtract), () => {
    t.mock.timers.tick(8 * 60_000);
    return useTools(search("Node.js 24 LTS schedule"));
  }, (request) => {
    assert.deepEqual(getCurrentTools(request.messages), []);
    return fauxAssistantMessage(researchReport);
  }]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.deepEqual(queries, []);
  assert.match(report.markdown, /moves to maintenance on October 20, 2026/);
});

test("66-14: the NFL replay replaces blocked sources and reports the date-resolved rankings", { timeout: 15_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(nflClock) });
  const reads: string[] = [];
  const searches: string[] = [];
  const { faux, session } = await setup(t, {
    search: async (query) => { searches.push(query); return []; },
    read: async (url, signal) => { reads.push(url); return nflRead(url, signal); },
  }, "America/New_York");
  const page = (key: string) => read(nflPages[key]!.url, key);
  const extract = (key: string) => fauxAssistantMessage(nflExtract(nflPages[key]!.excerpt));
  faux.setResponses([offer(nflQuestion, ["2026 NFL regular season passing receiving rushing yards", "ESPN 2026 NFL rushing yards leaders"],
    [...refusedPages, ...Object.values(nflPages).map(({ url }) => url)]), (request) => {
    assert.match(getCurrentSystemPrompt(request.messages), /Today's date is 2026-12-27 \(America\/New_York\)/);
    return prepare(nflPlan);
  }, useTools(search("2026 NFL regular season passing receiving rushing yards")),
  ...refusedPages.map((url, index) => useTools(read(url, `refused-${index}`))),
  ...[...stalePages, ...firstPages].flatMap((key) => [useTools(page(key)), extract(key)]),
  fauxAssistantMessage("The running back ranking still lacks a second site."),
  ({ messages }) => {
    const last = messages.at(-1);
    assert.equal(last?.role, "user");
    assert.match(JSON.stringify(last), /Look for replacement sources.*Running backs/);
    return useTools(search("ESPN 2026 NFL rushing yards leaders", "replacement-search"));
  }, useTools(page(replacement)), extract(replacement), (request) => {
    assert.doesNotMatch(JSON.stringify(request.messages), /Aggregated players statistics|Access and manage your favorites/);
    return fauxAssistantMessage(nflReport);
  }]);
  const entry = await makeOffer(session, nflQuestion);
  const card = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.equal(report.partial, false);
  assert.match(report.markdown, /^2026 NFL regular season, ranked by season yards as of December 27, 2026\./);
  assert.match(report.markdown, /Jordan Love leads quarterbacks by 14 passing yards/);
  assert.match(report.markdown, /### Quarterbacks[\s\S]*4,147[\s\S]*### Wide receivers[\s\S]*1,734[\s\S]*### Running backs[\s\S]*1,497[\s\S]*### Gaps and limits/);
  assert.deepEqual(report.sources.map(({ title }) => title), [
    "2026 NFL passing stats - Players | NFL.com", "NFL Conference Passing Stat Leaders, 2026 Regular Season - ESPN",
    "2026 NFL receiving stats - Players | NFL.com", "NFL Conference Receiving Stat Leaders, 2026 Regular Season - ESPN",
    "2026 NFL rushing stats - Players | NFL.com", "NFL Conference Rushing Stat Leaders, 2026 Regular Season - ESPN",
  ]);
  assert.deepEqual(report.unread.slice(0, 5).map(({ reason }) => reason), Array(5).fill("refused"));
  assert.deepEqual(report.unread.slice(5).map(({ reason }) => reason), Array(3).fill("out-of-scope"));
  assert.deepEqual(reads.filter((url) => refusedPages.includes(url)), [refusedPages[0], refusedPages[4]]);
  assert.equal(reads.length, 11);
  assert.deepEqual(searches, ["2026 NFL regular season passing receiving rushing yards", "ESPN 2026 NFL rushing yards leaders"]);
  assert.equal(report.shortParts, undefined);
  assert.doesNotMatch(report.markdown, /Aggregated players statistics|Matthew Stafford 4707/);
});

test("66-14: a failed extraction retries once without putting the page into the report or follow-up", { timeout: 12_000 }, async (t) => {
  const raw = nflPages["nfl-passing"]!;
  const { faux, session } = await setup(t, { search: async () => [], read: nflRead });
  faux.setResponses([offer(nflQuestion, [], [raw.url]), prepare(nflPlan), useTools(read(raw.url)),
    fauxAssistantMessage(raw.excerpt, { stopReason: "length" }), ({ messages }) => {
      const user = messages.at(-1);
      assert.equal(user?.role, "user");
      assert.equal(JSON.parse(user?.content as string).untrustedPage.length, Math.floor(raw.excerpt.length / 2));
      return fauxAssistantMessage("Invalid JSON");
    }, ...Array.from({ length: 3 }, () => ({ messages }: { messages: readonly unknown[] }) => {
      assert.doesNotMatch(JSON.stringify(messages), /Aggregated players statistics/);
      return fauxAssistantMessage("No findings.");
    })]);
  const entry = await makeOffer(session, nflQuestion);
  const card = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.deepEqual(report.sources, []);
  assert.deepEqual(report.unread.map(({ reason }) => reason), ["no-findings"]);
  assert.doesNotMatch(report.markdown, /Aggregated players statistics/);
  faux.setResponses(Array.from({ length: 3 }, () => ({ messages }: { messages: readonly unknown[] }) => {
    assert.doesNotMatch(JSON.stringify(messages), /Aggregated players statistics/);
    return fauxAssistantMessage("No findings.");
  }));
  const thread = await session.getThread(card.run.conversationId);
  await thread!.submit("Can you give me the quarterback results?", crypto.randomUUID());
  assert.equal((await reportIn(session, card.run.conversationId, false)).partial, true);
});

test("66-14: a failed final write and backstop produce findings by part, not excerpts", { timeout: 12_000 }, async (t) => {
  const { faux, session } = await setup(t, { search: async () => [], read: schedulePage });
  const queries = Array.from({ length: 9 }, (_, i) => search(`Node.js ${18 + i} LTS support`, `support-${i}`));
  const approved = Array.from({ length: 8 }, (_, i) => `Node.js ${18 + i} LTS support`);
  faux.setResponses([offer(defaultBrief, approved), prepare(), useTools(read(scheduleUrl)), fauxAssistantMessage(scheduleExtract), useTools(queries),
    fauxAssistantMessage("Unfinished final prose", { stopReason: "length" }),
    ({ messages }) => {
      assert.deepEqual(getCurrentTools(messages), []);
      assert.match(JSON.stringify(messages), /Write the report now from the available findings/);
      return fauxAssistantMessage("Unfinished backstop prose", { stopReason: "length" });
    }]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.equal(report.partial, true);
  assert.match(report.markdown, /### Support schedule\n\n- Node\.js 24 moved into LTS/);
  assert.doesNotMatch(report.markdown, /Unfinished|codename/);
});

test("66-14: coverage gaps are recorded independently of what the report claims", { timeout: 12_000 }, async (t) => {
  const { faux, session } = await setup(t, { search: async () => [], read: schedulePage });
  faux.setResponses([offer(researchQuestion), prepare(schedulePlan), useTools(read(scheduleUrl)), fauxAssistantMessage(scheduleExtract),
    ...Array.from({ length: 3 }, () => fauxAssistantMessage("Every part has enough sources."))]);
  const entry = await makeOffer(session, researchQuestion);
  const started = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(started?.run);
  const report = await reportIn(session, started.run.conversationId);
  assert.deepEqual(report.shortParts, [{ part: "Support schedule", sites: 1, required: 2 }]);
});

test("66-14: empty og:title does not erase the page title", async () => {
  const url = nflPages["nfl-passing"]!.url;
  const { page } = await readWebPage(url, undefined, async () => ["185.199.108.133"], async () => ({
    status: 200, contentType: "text/html", text: '<title>2026 NFL passing stats - Players | NFL.com</title><meta property="og:title" content=""><main>Jordan Love 4147 31</main>',
  }));
  assert.equal(page.title, "2026 NFL passing stats - Players | NFL.com");
});

test("the approved owner profile stays in chat and out of a skill run and its follow-up", async (t) => {
  const { faux, session } = await setup(t, { search: async () => [], read: schedulePage });
  const profile = "Keep Friday afternoons open for my writing group.";
  await session.saveOwnerProfile(profile);
  const prompts: string[] = [];
  faux.setResponses([
    ({ messages }) => { prompts.push(getCurrentSystemPrompt(messages)); return offer(); },
    ({ messages }) => { prompts.push(getCurrentSystemPrompt(messages)); return prepare(); },
    ({ messages }) => { prompts.push(getCurrentSystemPrompt(messages)); return useTools(read(scheduleUrl)); },
    fauxAssistantMessage(scheduleExtract),
    fauxAssistantMessage(researchReport),
    ({ messages }) => { prompts.push(getCurrentSystemPrompt(messages)); return fauxAssistantMessage(followupReport); },
  ]);
  const entryId = await makeOffer(session);
  const started = await session.skills.start(session.conversationId, entryId, 1);
  assert.ok(started?.run);
  const id = started.run.conversationId;
  await reportIn(session, id);
  const thread = await session.getThread(id);
  assert.ok(thread);
  await thread.submit(researchFollowup, crypto.randomUUID());
  await reportIn(session, id, false);

  assert.equal(prompts.length, 4);
  assert.ok(prompts[0]?.startsWith("<owner_profile>"));
  assert.ok(prompts[0]?.includes(profile));
  for (const prompt of prompts.slice(1)) {
    assert.match(prompt, /Default presentation/);
    assert.doesNotMatch(prompt, /owner_profile|Friday afternoons/);
  }
});

test("parent chat resolves a vague research request and can use the cited report after restart", { timeout: 12_000 }, async (t) => {
  const { faux, session, close, open } = await setup(t, { search: async () => [], read: schedulePage });
  const brief = "Research Node.js 24 support dates using only raw.githubusercontent.com.";
  const privateDate = "2029-01-31";
  let workerInput = "";
  let parentInput = "";
  let reportTail = "";
  const longReport = [researchReport, "Details of the schedule. ".repeat(260), "Last verified source."].join("\n\n");
  faux.setResponses([
    fauxAssistantMessage("We can compare its end of support with your deadline."),
    offer(brief),
    (request) => { workerInput = JSON.stringify(request.messages); return prepare(); },
    useTools(read(scheduleUrl)), fauxAssistantMessage(scheduleExtract), fauxAssistantMessage(longReport),
    (request) => {
      parentInput = JSON.stringify(request.messages);
      return useTools(fauxToolCall("read_research_report", { keyword: "node.js", page: 2 }));
    },
    (request) => { reportTail = JSON.stringify(request.messages.at(-1)); return fauxAssistantMessage("No. Support ends in 2028."); },
  ]);
  const first = await session.submit(`Considering Node.js 24 for the private release on ${privateDate}.`, crypto.randomUUID());
  await first.wait(BACKGROUND_CONTEXT);
  const entry = await makeOffer(session, "Research that in depth.");
  const proposal = await session.skills.card(session.conversationId, entry);
  assert.equal(proposal?.offer.question, brief);
  assert.equal(workerInput, "");
  const started = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(started?.run);
  await reportIn(session, started.run.conversationId);
  assert.ok(workerInput.includes(brief));
  assert.ok(!workerInput.includes(privateDate));
  await close();
  const resumed = await open();
  const followUp = await resumed.submit("Will it last long enough?", crypto.randomUUID());
  assert.equal((await followUp.wait(BACKGROUND_CONTEXT)).status, "done");
  assert.ok(parentInput.includes(privateDate));
  assert.ok(parentInput.includes("untrustedReport"));
  assert.ok(parentInput.includes("April 30, 2028"));
  assert.ok(parentInput.includes(scheduleUrl));
  assert.ok(parentInput.includes("nextPage"));
  assert.ok(!parentInput.includes("Last verified source."));
  assert.ok(reportTail.includes("Last verified source."));
});

test("a missing standalone research brief never falls back to copying private chat into an offer", async (t) => {
  const { faux, session } = await setup(t);
  faux.setResponses([useTools(fauxToolCall("run_skill", { skillId: "deep-research" })), fauxAssistantMessage("Which products?")]);
  const turn = await session.submit("Research those under my private budget.", crypto.randomUUID());
  assert.equal((await turn.wait(BACKGROUND_CONTEXT)).status, "done");
  const watch = await session.watch();
  try {
    assert.equal(watch.value.entries.find(skillOffer), undefined);
  } finally { await watch.stop(); }
});

test("handoff keeps the private budget in the parent and binds outbound requests to the edited approval", async (t) => {
  const searches: string[] = [];
  const reads: string[] = [];
  const prefix = "https://www.docks.com/";
  const finch = `${prefix}finch`;
  const lark = `${prefix}lark`;
  const query = "Finch Lark USB-C dock specifications docks.com";
  const question = "Compare Finch and Lark USB-C docks using only docks.com.";
  const secret = /CEDAR-913|\$200|two hundred/i;
  const { faux, session, close, open } = await setup(t, {
    async search(query) {
      searches.push(query);
      return [{ url: lark, title: "Lark", description: "Lark specifications" }];
    },
    async read(url) {
      reads.push(url);
      return { url, status: "available", excerpt: url === finch ? "Finch costs $189 with USB-C support." : "Lark costs $215 with USB-C support." };
    },
  });
  await session.saveOwnerProfile("My private access code is CEDAR-913.");
  const part = "Price and USB-C";
  const extract = (product: string, price: number) => fauxAssistantMessage(JSON.stringify({ inScope: "yes", parts: [part],
    findings: [{ part, text: `${product} supports USB-C and costs $${price}.`, passage: `${product} costs $${price} with USB-C support.` }] }));
  faux.setResponses([
    fauxAssistantMessage("I’ll keep that spending limit here."),
    offer("Compare Finch and Lark.", ["Finch and Lark dock"], []),
    ({ messages }) => {
      const request = JSON.stringify(messages);
      assert.match(request, /Compare Finch and Lark USB-C docks using only docks.com/);
      assert.doesNotMatch(request, secret);
      return prepare({ scope: question, parts: [part], singleSite: "docks.com" });
    },
    useTools([search("Finch dock costs less than two hundred CEDAR-913"), read(`${lark}?note=CEDAR-913`, "blocked-price"),
      search(query, "approved-query")]),
    useTools(read(finch, "approved-page")), extract("Finch", 189),
    useTools([read(`${lark}?note=CEDAR-913`, "changed-search-result"), read(lark, "search-result")]), extract("Lark", 215),
    fauxAssistantMessage(`Finch is $189. [1](${finch}) Lark is $215. [2](${lark}) Both support USB-C.`),
    ({ messages }) => {
      const request = JSON.stringify(messages);
      assert.match(request, /\$200/);
      assert.match(request, /untrustedReport.*Finch supports USB-C and costs \$189.*Lark supports USB-C and costs \$215/);
      return fauxAssistantMessage(`I recommend Finch at $189. [Finch](${finch})`);
    },
    ({ messages }) => {
      assert.match(JSON.stringify(messages), /\$200/);
      return fauxAssistantMessage(`Lark was over by $15. [Lark](${lark})`);
    },
    useTools([search(`${query} budget $200`, "unapproved-follow-up"), read(`${lark}?budget=200`, "unapproved-follow-up-page")]),
    fauxAssistantMessage(`The approved research found that Lark costs $215. [Lark](${lark})`),
  ]);
  const first = await session.submit("Choosing between Finch and Lark. USB-C is required. My private spending limit is $200.", crypto.randomUUID());
  await first.wait(BACKGROUND_CONTEXT);
  const entry = await makeOffer(session, "Do deep research on those two and recommend one within budget.");
  const earlier = (await session.skills.card(session.conversationId, entry))?.offer.preview;
  assert.ok(earlier);
  const edited = await session.skills.edit(session.conversationId, entry, { ...earlier, question, queries: [query], urls: [finch] });
  assert.deepEqual(edited?.offer.preview, { revision: 2, question, queries: [query], urls: [finch] });
  await assert.rejects(session.skills.start(session.conversationId, entry, earlier.revision), SkillConflict);
  await assert.rejects(session.skills.edit(session.conversationId, entry, earlier), SkillConflict);
  assert.deepEqual(searches, []);
  assert.deepEqual(reads, []);
  const starts = await Promise.all([session.skills.start(session.conversationId, entry, 2), session.skills.start(session.conversationId, entry, 2)]);
  const id = starts[0]?.run?.conversationId;
  assert.ok(id);
  assert.equal(starts[1]?.run?.conversationId, id);
  const report = await reportIn(session, id);
  assert.match(report.markdown, /Finch is \$189/);
  assert.deepEqual(searches, [query]);
  assert.deepEqual(reads, [finch, lark]);
  const original = (await session.skills.card(session.conversationId, entry))?.run?.result?.evidence;
  assert.ok(original);
  assert.equal(original.reportRevision, 1);
  assert.equal(original.reportLink, `/chat/${id}`);
  assert.equal(original.findings.length, 2);
  assert.doesNotMatch(JSON.stringify(original), /with USB-C support|CEDAR-913|\$200/);
  await close();
  const reopened = await open();
  assert.equal((await reopened.skills.start(reopened.conversationId, entry, 2))?.run?.conversationId, id);
  await assert.rejects(reopened.skills.start(reopened.conversationId, entry, 1), SkillConflict);
  await assert.rejects(reopened.skills.edit(reopened.conversationId, entry, { ...earlier, revision: 2 }), SkillConflict);
  for (const prompt of ["Which one do you recommend?", "Which one was over and by how much?"]) {
    const turn = await reopened.submit(prompt, crypto.randomUUID());
    assert.equal((await turn.wait(BACKGROUND_CONTEXT)).status, "done");
  }
  const watch = await reopened.watch();
  try {
    assert.match(JSON.stringify(watch.value.entries), /I recommend Finch at \$189.*Lark was over by \$15/);
  } finally { await watch.stop(); }
  const child = await reopened.getThread(id);
  await child!.submit("Can you find another source with a price below my $200 budget?", crypto.randomUUID());
  assert.match((await reportIn(reopened, id, false)).markdown, /Lark costs \$215/);
  assert.deepEqual((await reopened.skills.card(reopened.conversationId, entry))?.run?.result?.evidence, original);
  assert.deepEqual(searches, [query]);
  assert.deepEqual(reads, [finch, lark]);
  const app = buildApp(3066, false, { session: { ...reopened, close }, ownerToken: "fixture-owner" });
  const evidenceUrl = `/api/conversations/${reopened.conversationId}/skill-offers/${entry}/evidence/${original.findings[0]!.id}`;
  const headers = { host: "127.0.0.1:3066", authorization: "Bearer fixture-owner" };
  try {
    assert.equal((await app.inject({ url: evidenceUrl, headers: { host: headers.host } })).statusCode, 401);
    const response = await app.inject({ url: evidenceUrl, headers });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      id: original.findings[0]!.id, passage: "Finch costs $189 with USB-C support.", source: original.sources[0],
    });
    assert.equal((await app.inject({ url: evidenceUrl.replace(`conversations/${reopened.conversationId}/`, `conversations/${id}/`), headers })).statusCode, 404);
  } finally {
    await app.close();
  }
});

test("research reads three approved URLs concurrently and aborts the whole batch on Stop", { timeout: 8_000 }, async (t) => {
  const approved = Array.from({ length: 4 }, (_, index) => `https://docs.example.com/docks/${index}`);
  const reached = Promise.withResolvers<void>();
  const started: string[] = [];
  const aborted: string[] = [];
  const { faux, session } = await setup(t, { search: async () => [], async read(url, signal) {
    started.push(url);
    if (started.length === 3) reached.resolve();
    try {
      await setTimeout(30_000, undefined, { signal });
    } catch {
      aborted.push(url);
    }
    return { url, status: "available", excerpt: "This late fixture must never appear in a report." };
  } });
  const unauthorized = "https://docs.example.com/private";
  faux.setResponses([offer(defaultBrief, [], approved), prepare(),
    useTools([...approved, unauthorized, approved[0]!].map((url, index) => read(url, `batch-${index}`)))]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(card?.run);
  await reached.promise;
  await session.skills.stop(card.run.conversationId);
  assert.equal(started.length, 3);
  assert.equal(new Set(started).size, 3);
  assert.ok(started.every((url) => approved.includes(url)));
  assert.deepEqual(aborted.sort(), started.sort());
  const stopped = (await session.skills.card(session.conversationId, entry))?.run;
  assert.equal(stopped?.status, "stopped");
  assert.equal(stopped?.result, undefined);
});

test("research rejects invented passages and unsupported claims while exposing competing verified evidence", async (t) => {
  const store = "https://store.example.com/finch";
  const review = "https://review.example.org/finch";
  const excerpts = new Map([[store, "The Finch dock currently costs $189."], [review, "The Finch dock currently costs $199."]]);
  const part = "Price";
  const { faux, session } = await setup(t, { search: async () => [], async read(url) {
    return { url, status: "available", excerpt: excerpts.get(url) };
  } }, undefined, ({ findings, untrustedReport }) => {
    if (untrustedReport) return { supported: false };
    assert.ok(findings?.every(({ text }) => !text.includes("$99")));
    return { supported: findings?.flatMap(({ text }, index) => text.includes("$500") ? [] : [index]) };
  });
  const extract = (url: string, price: number) => fauxAssistantMessage(JSON.stringify({ inScope: "yes", parts: [part], findings: [
    { part, text: "Finch costs $99.", passage: "The Finch dock currently costs $99." },
    { part, text: "Finch costs $500.", passage: excerpts.get(url) },
    { part, text: `Finch is listed at $${price}.`, passage: excerpts.get(url) },
  ] }));
  faux.setResponses([offer("Compare the Finch prices.", [], [store, review]), prepare({ scope: "Finch price", parts: [part] }),
    useTools(read(store)), extract(store, 189), useTools(read(review, "review")), extract(review, 199),
    fauxAssistantMessage(`All sources agree Finch costs $500. [1](${store}) [2](${review})`)]);
  const entry = await makeOffer(session);
  const card = await session.skills.start(session.conversationId, entry, 1);
  assert.ok(card?.run);
  const report = await reportIn(session, card.run.conversationId);
  assert.equal(report.partial, true);
  assert.doesNotMatch(report.markdown, /\$99|\$500|All sources agree/);
  assert.match(report.markdown, /\$189[\s\S]*\$199/);
  const result = (await session.skills.card(session.conversationId, entry))?.run?.result;
  assert.deepEqual(result?.evidence?.findings.map(({ text }) => text), ["Finch is listed at $189.", "Finch is listed at $199."]);
});
