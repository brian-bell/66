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

const use = (name: string, args: Record<string, string>) =>
  fauxAssistantMessage(fauxToolCall(name, args, { id: crypto.randomUUID() }), { stopReason: "toolUse" });
const personal = (source: string, args: Record<string, string> = {}) => use("read_personal_source", { source, ...args });

async function setup(t: TestContext, web: SkillWeb = {}, withGitHub = false) {
  const folder = await mkdtemp(join(tmpdir(), "66-chat-sources-"));
  const redirectUri = "http://127.0.0.1:3066";
  const requests: string[] = [];
  const verified: string[] = [];
  const google = googleFixture(redirectUri, requests);
  const github = withGitHub ? gitHubFixture(join(folder, "github.pem")) : undefined;
  const service = openBriefings({ path: join(folder, "host.sqlite"), keyPath: join(folder, "oauth.key"),
    redirectUri, now: calendarNow, google: googleCredentials, github: github?.credentials,
    fetch: (input, options) => github && new URL(String(input)).hostname === "api.github.com"
      ? github.fetch(input, options) : google(input, options) });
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
  faux.setResponses([use("lookup_web", { query: "Node.js release notes" }), (request) => {
    input = JSON.stringify(request.messages.at(-1));
    return fauxAssistantMessage(`[Release](${page})`);
  }]);
  await run("Look up Node.js release notes please.");
  assert.deepEqual(searches, ["Node.js release notes"]);
  assert.deepEqual(reads, [page, "https://failed.org/"]);
  assert.ok(input.includes("Offline sync was added.") && input.includes(page));
  assert.doesNotMatch(input, /Misleading claim|127\.0\.0\.1/);
});

test("private tool data cannot become public queries or routine verification URLs, and arbitrary mail IDs fail closed", async (t) => {
  const searches: string[] = [];
  const { session, requests, faux, run, connect, verified } = await setup(t, {
    async search(query) { searches.push(query); return []; },
  });
  await connect();
  await session.saveOwnerProfile("My secret is CEDAR-913.");
  faux.setResponses([personal("gmail", { messageId: "abc001" }), personal("gmail"),
    use("lookup_web", { query: "Walkthrough planning" }), use("search_routine_web", { query: "CEDAR-913" }),
    use("lookup_web", { query: "http://127.0.0.1/private" }),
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
    use("lookup_web", { query: "CEDAR-913" }),
    use("search_routine_web", { query: "two hundred" }),
    fauxAssistantMessage("Give me a standalone public topic."),
    use("lookup_web", { query: "latest release notes" }),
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
  await run("Did v4 add offline sync? Check the latest release notes.");
  assert.deepEqual(searches, ["latest release notes"]);
  assert.deepEqual(reads, [url]);
  assert.equal((await session.listThreads()).conversations.filter(({ kind }) => kind === "skill").length, 0);
});
