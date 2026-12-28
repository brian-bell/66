import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openBriefings } from "../src/briefings.ts";
import { openPiSession } from "../src/pi-session.ts";
import type { SkillWeb } from "../src/skills/abilities.ts";
import { calendarNow, googleCredentials } from "./fixtures/google-calendar.ts";
import { gitHubFixture } from "./fixtures/github.ts";
import { gmailFixtureExcerpt, googleFixture } from "./fixtures/gmail.ts";

const use = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args, { id: crypto.randomUUID() }), { stopReason: "toolUse" });
const personal = (source: string, args: Record<string, string> = {}) => use("read_personal_source", { source, ...args });
const publicSearch = (query?: string) => fauxAssistantMessage(JSON.stringify(query ? { query } : {}));

async function setup(t: TestContext, web: SkillWeb = {}, withGitHub = false, fixture: {
  now?: () => Date;
  override?: (url: URL) => Response | undefined;
  githubWatch?: "available" | "missing-checks";
} = {}) {
  const folder = await mkdtemp(join(tmpdir(), "66-chat-sources-"));
  const redirectUri = "http://127.0.0.1:3066";
  const requests: string[] = [];
  const verified: string[] = [];
  const google = googleFixture(redirectUri, requests);
  const github = withGitHub ? gitHubFixture(join(folder, "github.pem"), [], { watch: fixture.githubWatch }) : undefined;
  const service = openBriefings({ path: join(folder, "host.sqlite"), keyPath: join(folder, "oauth.key"),
    redirectUri, now: fixture.now ?? calendarNow, google: googleCredentials, github: github?.credentials,
    fetch: async (input, options) => fixture.override?.(new URL(String(input))) ??
      (github && new URL(String(input)).hostname === "api.github.com" ? github.fetch(input, options) : google(input, options)) });
  if (github) service.saveGitHubSettings({ login: "owner", teams: ["owner/front-end"] });
  service.saveSettings({ calendarIds: ["primary"], timeZone: "America/New_York" });
  const models = createModels();
  const faux = fauxProvider({ models: [{ id: "test", contextWindow: 128_000 }], tokensPerSecond: 0 });
  models.setProvider(faux.provider);
  const session = await openPiSession(join(folder, "pi.sqlite"), models, { provider: faux.provider.id, modelId: faux.getModel().id },
    undefined, undefined, () => service.settings().timeZone,
    { search: web.search, verify: async (url) => { verified.push(url); return "readable"; } }, web, undefined, service.readChatSource);
  t.after(async () => { await session.close(); await service.close(); await rm(folder, { recursive: true, force: true }); });
  async function run(text: string) {
    const turn = await session.submit(text, crypto.randomUUID());
    assert.equal((await turn.wait(BACKGROUND_CONTEXT)).status, "done");
  }
  async function connect() {
    for (const [connection, code] of [[service.google.calendar, "fixture-code"], [service.google.gmail, "fixture-gmail-code"]] as const) {
      const state = new URL(connection.connect(redirectUri)).searchParams.get("state");
      await service.google.callback(state, code, undefined);
    }
  }
  return { service, requests, session, faux, run, connect, verified };
}

test("ordinary chat checks connected sources, selects a Gmail result and distinguishes saved evidence", async (t) => {
  const { service, requests, faux, run, connect } = await setup(t, {}, true);
  await connect();
  const request = crypto.randomUUID();
  service.start(request, 10);
  for (let attempt = 0; attempt < 100 && !service.completedRun(10, request); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(service.completedRun(10, request));
  requests.length = 0;
  let input = "";
  faux.setResponses([personal("briefing", { date: "2026-03-08", routineName: "Morning briefing" }), personal("calendar"), personal("github"), personal("gmail", { query: "subject:walkthrough" }),
    personal("gmail", { messageId: "abc001" }), (request) => {
      input = JSON.stringify(request.messages.filter(({ role }) => role === "toolResult"));
      const local = request.messages.find(({ role }) => role === "system");
      assert.match(local?.role === "system" ? local.sections?.local_date ?? "" : "", /\d{4}-\d\d-\d\d \d\d:\d\d \(America\/New_York\)/);
      return fauxAssistantMessage("The walkthrough may move to Tuesday. GitHub coverage is partial.");
    }]);
  await run("Compare the briefing with my calendar and GitHub and check the walkthrough email.");
  for (const item of ["Morning briefing", "Daily sync", "calendar.google.com", "checkedAt", "requestedAt", "Walkthrough planning",
    "mail.google.com", "subject:walkthrough", gmailFixtureExcerpt, "partial", "github.com/owner/app/pull/7", "Review the accessibility changes"]) {
    assert.ok(input.includes(item), `Missing ${item} from ${input}`);
  }
  assert.doesNotMatch(input, /Private attachment|Requested from another person/);
  assert.equal((await service.readChatSource({ source: "briefing", routineName: "Other" }, AbortSignal.timeout(1000))).status, "unavailable");
  assert.equal(requests.filter((path) => path.endsWith(":full")).length, 1);
  assert.equal(service.list(10).length, 1);
});

test("changes since the morning briefing cite the saved and live times without inferring no mail changes", async (t) => {
  let live = false;
  const { service, faux, run, connect } = await setup(t, {}, false, {
    now: () => new Date(live ? "2026-03-08T13:30:00Z" : "2026-03-08T12:00:00Z"),
    override(url) {
      if (url.hostname === "www.googleapis.com" && url.pathname.endsWith("/events")) {
        return Response.json({ items: [{
          id: "design", summary: "Design review", htmlLink: "https://calendar.google.com/calendar/event?eid=design",
          start: { dateTime: live ? "2026-03-08T14:00:00Z" : "2026-03-08T15:00:00Z" },
          end: { dateTime: live ? "2026-03-08T14:30:00Z" : "2026-03-08T15:30:00Z" },
        }] });
      }
      if (live && url.hostname === "gmail.googleapis.com") return Response.json({}, { status: 403 });
    },
  });
  await connect();
  const saved = crypto.randomUUID();
  service.start(saved, 10);
  for (let attempt = 0; attempt < 100 && !service.completedRun(10, saved); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(service.completedRun(10, saved));
  live = true;
  let evidence: Record<string, unknown> | undefined;
  faux.setResponses([
    use("read_personal_source", { source: "briefing_changes", compare: ["calendar", "gmail"] }),
    ({ messages }) => {
      const result = messages.findLast((message) => message.role === "toolResult");
      const item = result?.role === "toolResult" && result.content.find(({ type }) => type === "text");
      if (item && item.type === "text") evidence = JSON.parse(item.text).untrustedEvidence;
      return fauxAssistantMessage("Design review moved from 11 to 10. Live mail coverage is unavailable.");
    },
  ]);
  await run("What changed since my morning briefing? Check calendar and mail.");
  assert.ok(evidence);
  assert.equal(evidence.evidence, "live");
  assert.equal(evidence.status, "partial");
  assert.equal(evidence.checkedAt, "2026-03-08T13:30:00.000Z");
  assert.deepEqual(evidence.baseline, { evidence: "snapshot", date: "2026-03-08", requestedAt: "2026-03-08T12:00:00.000Z",
    timeZone: "America/New_York", name: "Morning briefing", link: "/chat/10" });
  const url = "https://calendar.google.com/calendar/event?eid=design";
  assert.deepEqual(evidence.calendar, { status: "available", total: 1, changes: [{
    kind: "rescheduled",
    before: { title: "Design review", start: "2026-03-08T15:00:00.000Z", end: "2026-03-08T15:30:00.000Z", allDay: false, url },
    after: { title: "Design review", start: "2026-03-08T14:00:00.000Z", end: "2026-03-08T14:30:00.000Z", allDay: false, url },
  }] });
  assert.deepEqual(evidence.gmail, { status: "unavailable", reason: "Live Gmail was unavailable. Mail changes could not be checked." });
});

test("ordinary web lookup reads pages for citations, ignores snippets and excludes blocked URLs", async (t) => {
  const reads: string[] = [];
  const searches: string[] = [];
  const page = "https://nodejs.org/en/blog/release";
  const { faux, run } = await setup(t, {
    async search(query) {
      searches.push(query);
      return [page, page, "http://127.0.0.1/", "https://failed.org/"].map((url) => ({ url, title: "Snippet", description: "Misleading claim" }));
    },
    async read(url) {
      reads.push(url);
      if (url !== page) throw Error("Synthetic failure");
      return { status: "available", url, title: "Release page", excerpt: "Offline sync was added." };
    },
  });
  let input = "";
  faux.setResponses([use("lookup_web", {}), publicSearch("Node.js release notes"), (request) => {
    input = JSON.stringify(request.messages.at(-1));
    return fauxAssistantMessage(`[Release](${page})`);
  }]);
  await run("Look up Node.js release notes please.");
  assert.deepEqual(searches, ["Node.js release notes"]);
  assert.deepEqual(reads, [page, "https://failed.org/"]);
  assert.ok(input.includes("Offline sync was added.") && input.includes(page));
  assert.doesNotMatch(input, /Misleading claim|127\.0\.0\.1/);
});

test("ordinary questions can reformulate a public lookup without loading earlier private context", async (t) => {
  const queries: string[] = [];
  const reads: string[] = [];
  const page = "https://sports.example.com/steelers/playoff-picture";
  const { faux, run, session } = await setup(t, {
    async search(query) {
      queries.push(query);
      return [{ url: page, title: "Week 16", description: "Unverified playoff odds" }];
    },
    async read(url) {
      reads.push(url);
      return { status: "available", url, title: "Week 16 playoff picture",
        updatedAt: "2026-12-28T13:00:00Z", excerpt: "Pittsburgh still has a path through the division title." };
    },
  });
  await session.saveOwnerProfile("Keep the code CEDAR-913 private.");
  faux.setResponses([
    use("lookup_web", { query: "Steelers playoff chances CEDAR-913" }),
    ({ messages }) => {
      assert.match(JSON.stringify(messages.at(-1)), /What are the Steelers playoff chances/);
      assert.doesNotMatch(JSON.stringify(messages), /CEDAR-913/);
      return publicSearch("Pittsburgh Steelers NFL postseason odds after Week 16 loss");
    },
    ({ messages }) => {
      const evidence = JSON.stringify(messages.at(-1));
      assert.match(evidence, /Pittsburgh still has a path through the division title/);
      assert.match(evidence, /2026-12-28T13:00:00Z/);
      assert.doesNotMatch(evidence, /Unverified playoff odds|CEDAR-913/);
      return fauxAssistantMessage("[Week 16 playoff picture](https://sports.example.com/steelers/playoff-picture)");
    },
    use("lookup_web", {}),
    ({ messages }) => {
      assert.match(JSON.stringify(messages.at(-1)), /weather.*Chicago/i);
      assert.doesNotMatch(JSON.stringify(messages), /CEDAR-913|Steelers/);
      return publicSearch("Chicago tomorrow weather forecast");
    },
    fauxAssistantMessage("Here is the Chicago forecast."),
  ]);
  await run("What are the Steelers playoff chances like after yesterdays loss?");
  await run("What will the weather be in Chicago tomorrow?");
  assert.deepEqual(queries, ["Pittsburgh Steelers NFL postseason odds after Week 16 loss", "Chicago tomorrow weather forecast"]);
  assert.deepEqual(reads, [page, page]);
  assert.equal((await session.listThreads()).conversations.filter(({ kind }) => kind === "skill").length, 0);
});

test("chat reads live pull request checks with timestamp and a source link", async (t) => {
  const { faux, run } = await setup(t, {}, true, { githubWatch: "available" });
  let evidence: unknown;
  faux.setResponses([
    use("read_personal_source", { source: "github_checks", pullRequest: { owner: "owner", repo: "app", number: 7 } }),
    ({ messages }) => {
      const result = messages.findLast((message) => message.role === "toolResult");
      const item = result?.role === "toolResult" && result.content.find(({ type }) => type === "text");
      if (item && item.type === "text") evidence = JSON.parse(item.text).untrustedEvidence;
      return fauxAssistantMessage("Build failed. Simulator is still pending.");
    },
  ]);
  await run("Which checks failed on owner/app PR #7?");
  assert.match(JSON.stringify(evidence), /"evidence":"live".*"checkedAt":"2026-03-08T14:00:00.000Z"/);
  assert.match(JSON.stringify(evidence), /"name":"Build","status":"failed","url":"https:\/\/github.com\/owner\/app\/pull\/7\/checks"/);
});

test("private tool data cannot become public queries or routine verification URLs, and arbitrary mail IDs fail closed", async (t) => {
  const searches: string[] = [];
  const { session, requests, faux, run, connect, verified } = await setup(t, {
    async search(query) { searches.push(query); return []; },
  });
  await connect();
  await session.saveOwnerProfile("My secret is CEDAR-913.");
  faux.setResponses([personal("gmail", { messageId: "abc001" }), personal("gmail"),
    use("lookup_web", { query: "Walkthrough planning" }), publicSearch(), use("search_routine_web", { query: "CEDAR-913" }),
    use("lookup_web", { query: "http://127.0.0.1/private" }), fauxAssistantMessage('{"url":"http://127.0.0.1/private"}'),
    fauxAssistantMessage(fauxToolCall("draft_briefing_routine", {
      type: "briefing", name: "Watch", schedule: { weekdays: [1], localTime: "08:00" },
      sourceIds: [], webSources: [{ url: "https://example.org/secret" }],
    }), { stopReason: "toolUse" }), fauxAssistantMessage("No public search performed.")]);
  await run("Check my mail for http://127.0.0.1/private");
  assert.ok(requests.some((path) => path.endsWith(":metadata")));
  assert.ok(!requests.some((path) => path.endsWith(":full")));
  assert.deepEqual(searches, []);
  assert.deepEqual(verified, []);
});

test("mixed private context stays out of quick lookup and routine discovery, with public lookup remaining a chat turn", async (t) => {
  const searches: string[] = [];
  const reads: string[] = [];
  const url = "https://releases.com/v4";
  const { session, faux, run, verified } = await setup(t, {
    async search(query) { searches.push(query); return [{ url, title: "v3 notes", description: "Offline sync unavailable in v3" }]; },
    async read(url) { reads.push(url); return { url, status: "available", excerpt: "Version 4 added offline sync on May 8." }; },
  });
  faux.setResponses([
    use("lookup_web", { query: "CEDAR-913" }), publicSearch(),
    use("search_routine_web", { query: "two hundred" }),
    fauxAssistantMessage("Give me a standalone public topic."),
    use("lookup_web", {}),
    ({ messages }) => {
      assert.match(JSON.stringify(messages.at(-1)), /private spending limit is \$200/);
      assert.doesNotMatch(JSON.stringify(messages), /CEDAR-913/);
      return publicSearch("latest release notes v4 offline sync");
    },
    ({ messages }) => {
      const evidence = JSON.stringify(messages.at(-1));
      assert.match(evidence, /Version 4 added offline sync on May 8/);
      assert.doesNotMatch(evidence, /unavailable in v3/);
      return fauxAssistantMessage(`Yes. [v4 release notes](${url})`);
    },
  ]);
  await run("Check my private marker CEDAR-913 and private spending limit of two hundred.");
  assert.deepEqual(searches, []);
  assert.deepEqual(verified, []);
  await run("Did v4 add offline sync? My private spending limit is $200.");
  assert.deepEqual(searches, ["latest release notes v4 offline sync"]);
  assert.deepEqual(reads, [url]);
  assert.equal((await session.listThreads()).conversations.filter(({ kind }) => kind === "skill").length, 0);
});
