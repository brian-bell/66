import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { sourceCollectionTimeoutMs } from "../src/briefing-collection.ts";
import { openBriefings, validCalendarPreferences, type Briefings } from "../src/briefings.ts";
import { calendarFixture, calendarNow, fixtureRefreshToken, googleCredentials } from "./fixtures/google-calendar.ts";
import { gmailFixtureExcerpt, googleFixture } from "./fixtures/gmail.ts";

async function result(service: Briefings, thread: number, request: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const run = service.list(thread).find((item) => item.requestId === request);
    assert.ok(run);
    if (run.status !== "running") {
      assert.equal(run.status, "completed");
      assert.ok(run.status === "completed");
      return run.calendar;
    }
    await setTimeout(10);
  }
  assert.fail("Briefing did not finish");
}

test("a restarted briefing fetches only unfinished web sources and preserves their approved order", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-web-progress-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const options = { path: join(directory, "host.sqlite"), keyPath: join(directory, "oauth.key"),
    redirectUri: "http://127.0.0.1:3066", now: calendarNow };
  const urls = ["https://nodejs.org/releases", "https://nodejs.org/feed"];
  const requestId = randomUUID();
  const thread = 42;
  const first = openBriefings({
    ...options,
    async readWebSource(url, signal) {
      if (url === urls[0]) await setTimeout(30_000, undefined, { signal });
      return { url, status: "available", excerpt: "Before restart" };
    },
  });
  try {
    first.start(requestId, thread, undefined, {
      name: "Release notes", timeZone: "UTC", sourceIds: [], webSources: urls.map((url) => ({ url })),
    });
    for (let attempt = 0; attempt < 100 && !first.getRun(thread, requestId)?.web?.length; attempt++) await setTimeout(5);
    assert.deepEqual(first.getRun(thread, requestId)?.web?.map(({ url }) => url), [urls[1]]);
    assert.equal(first.getRun(thread, requestId)?.status, "running");
  } finally {
    await first.close();
  }

  const fetched: string[] = [];
  const restored = openBriefings({
    ...options,
    async readWebSource(url) {
      fetched.push(url);
      return { url, status: "available", excerpt: "After restart" };
    },
  });
  try {
    restored.resume();
    await result(restored, thread, requestId);
    assert.deepEqual(fetched, [urls[0]]);
    assert.deepEqual(restored.completedRun(thread, requestId)?.web?.map(({ url, excerpt }) => [url, excerpt]), [
      [urls[0], "After restart"], [urls[1], "Before restart"],
    ]);
  } finally {
    await restored.close();
  }
});

test("Calendar briefing uses read-only OAuth and saves paginated, partial, and empty results", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-calendar-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const redirectUri = "http://127.0.0.1:3066";
  const options = { path: join(directory, "host.sqlite"), keyPath: join(directory, "oauth.key"), redirectUri,
    google: googleCredentials, fetch: calendarFixture(redirectUri), now: calendarNow };
  const first = openBriefings(options);
  const request = randomUUID();
  try {
    const settings = { calendarIds: ["primary", "missing"], timeZone: "America/New_York" };
    assert.equal(validCalendarPreferences(settings), true);
    assert.equal(validCalendarPreferences({ ...settings, timeZone: "+05:00" }), false);
    assert.equal(validCalendarPreferences({ ...settings, calendarIds: ["primary", "../events"] }), false);
    assert.equal(first.settings().google, "disconnected");
    first.saveSettings(settings);
    const consent = new URL(first.google.calendar.connect(redirectUri));
    assert.equal(consent.origin, "https://accounts.google.com");
    assert.equal(consent.searchParams.get("scope"), "https://www.googleapis.com/auth/calendar.events.readonly");
    assert.equal(consent.searchParams.get("access_type"), "offline");
    assert.equal(consent.searchParams.get("code_challenge_method"), "S256");
    assert.match(consent.searchParams.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
    const state = consent.searchParams.get("state");
    assert.equal(await first.google.callback("wrong-state", "fixture-code", undefined), undefined);
    assert.equal(await first.google.callback(state, "fixture-code", undefined), redirectUri + "/settings/connections?google=connected");
    assert.equal(await first.google.callback(state, "fixture-code", undefined), undefined);
    assert.equal(first.settings().google, "connected");
    assert.equal((await stat(options.keyPath)).mode & 0o777, 0o600);
    assert.equal((await readFile(options.path)).includes(fixtureRefreshToken), false);

    const initial = first.start(request, 42);
    assert.equal(initial.date, "2026-03-08");
    assert.deepEqual(first.start(request, 42), initial);
    const calendar = await result(first, 42, request);
    assert.equal(calendar.status, "partial");
    assert.deepEqual(calendar.coverage, [
      { calendarId: "primary", status: "available" }, { calendarId: "missing", status: "unavailable" },
    ]);
    assert.deepEqual(calendar.events.map(({ title, allDay }) => [title, allDay]), [
      ["Team offsite", true], ["Daily sync", false], ["Design review", false],
    ]);
    assert.equal(calendar.events[1]?.url, "https://calendar.google.com/calendar/event?eid=fixture");
    assert.equal(calendar.events[2]?.url, undefined);
    assert.equal(calendar.nextEventId, calendar.events[1]?.id);
    assert.deepEqual(calendar.conflictIds, calendar.events.slice(1).map(({ id }) => id));
  } finally {
    await first.close();
  }

  const restored = openBriefings(options);
  try {
    assert.equal(restored.start(request, 42).status, "completed");
    restored.saveSettings({ calendarIds: ["empty"], timeZone: "America/New_York" });
    const empty = restored.start(randomUUID(), 42);
    const emptyCalendar = await result(restored, 42, empty.requestId);
    assert.equal(emptyCalendar.status, "available");
    assert.deepEqual(emptyCalendar.events, []);

    restored.saveSettings({ calendarIds: ["revoked"], timeZone: "America/New_York" });
    const revoked = restored.start(randomUUID(), 42);
    const unavailable = await result(restored, 42, revoked.requestId);
    assert.equal(unavailable.reason, "connect");
    assert.equal(unavailable.status, "unavailable");
    assert.equal(restored.settings().google, "reconnect");
  } finally {
    await restored.close();
  }
});

test("Calendar retries transient pages once and stops at the briefing deadline", { timeout: 5_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-calendar-retry-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const redirectUri = "http://127.0.0.1:3066";
  const fixture = calendarFixture(redirectUri);
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) =>
    ms === sourceCollectionTimeoutMs ? deadline.signal : timeout(ms));
  const refreshing = Promise.withResolvers<void>();
  const primaryComplete = Promise.withResolvers<void>();
  const counts = new Map<string, number>();
  const retryNow = { headers: { "Retry-After": "0" } };

  const service = openBriefings({
    path: join(directory, "host.sqlite"), keyPath: join(directory, "oauth.key"),
    redirectUri, google: googleCredentials, now: calendarNow,
    async fetch(input, options) {
      const url = new URL(String(input));
      if (url.hostname === "oauth2.googleapis.com") {
        if (new URLSearchParams(String(options?.body)).get("grant_type") === "refresh_token") {
          refreshing.resolve();
          await setTimeout(30_000, undefined, { signal: options?.signal ?? undefined });
        }
        return fixture(input, options);
      }
      const calendarId = url.pathname.split("/").at(-2);
      const page = url.searchParams.get("pageToken") ?? "first";
      const key = `${calendarId}:${page}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (calendarId === "primary") {
        if (count === 1) return page === "first" ? Response.json({}, { status: 503, ...retryNow })
          : Response.json({ error: { errors: [{ reason: "rateLimitExceeded" }] } }, { status: 403, ...retryNow });
        if (page === "next") primaryComplete.resolve();
      }
      if (calendarId === "waiting") {
        if (page === "next") return Response.json({}, { status: 429, headers: { "Retry-After": "1" } });
        return Response.json({ nextPageToken: "next", items: [{
          id: "saved", summary: "Saved before timeout",
          start: { date: "2026-03-08" }, end: { date: "2026-03-09" },
        }] });
      }
      if (calendarId === "refreshing") return Response.json({}, { status: count === 1 ? 429 : 401, ...retryNow });
      if (calendarId === "busy") return Response.json({}, { status: 503, ...retryNow });
      return fixture(input, options);
    },
  });
  try {
    const calendarIds = ["primary", "waiting", "refreshing", "busy", "missing"];
    service.saveSettings({ calendarIds, timeZone: "America/New_York" });
    const consent = new URL(service.google.calendar.connect(redirectUri));
    await service.google.callback(consent.searchParams.get("state"), "fixture-code", undefined);
    const { requestId, conversationId } = service.start(randomUUID(), 42);
    await Promise.all([primaryComplete.promise, refreshing.promise]);
    assert.equal(service.getRun(conversationId, requestId)?.status, "running");
    assert.equal(counts.get("waiting:next"), 1);
    deadline.abort(new DOMException("Briefing timed out", "TimeoutError"));

    const calendar = await result(service, conversationId, requestId);
    assert.equal(calendar.status, "partial");
    assert.deepEqual(calendar.coverage, [
      { calendarId: "primary", status: "available" },
      { calendarId: "waiting", status: "incomplete" },
      { calendarId: "refreshing", status: "unavailable" },
      { calendarId: "busy", status: "unavailable" },
      { calendarId: "missing", status: "unavailable" },
    ]);
    assert.deepEqual(calendar.events.map(({ title }) => title), [
      "Team offsite", "Saved before timeout", "Daily sync", "Design review",
    ]);
    assert.equal(counts.get("primary:first"), 2);
    assert.equal(counts.get("primary:next"), 2);
    assert.equal(counts.get("refreshing:first"), 2);
    assert.equal(counts.get("waiting:next"), 1);
    assert.equal(counts.get("busy:first"), 2);
    assert.equal(counts.get("missing:first"), 1);
  } finally {
    await service.close();
  }
});

test("Gmail has its own OAuth grant and persists headers while fetching reply excerpts on demand", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-gmail-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const redirectUri = "http://127.0.0.1:3066";
  const requests: string[] = [];
  const path = join(directory, "host.sqlite");
  const service = openBriefings({
    path, keyPath: join(directory, "oauth.key"), redirectUri,
    google: googleCredentials, fetch: googleFixture(redirectUri, requests), now: calendarNow,
    draftReply: async (input) => {
      assert.deepEqual(input, { subject: "Walkthrough planning", excerpt: gmailFixtureExcerpt });
      return "Could I confirm Tuesday tomorrow?";
    },
  });
  t.after(() => service.close());
  service.saveSettings({ calendarIds: ["primary"], timeZone: "America/New_York" });
  const consent = async (reader: typeof service.google.calendar, code: string, scope: string) => {
    const url = new URL(reader.connect(redirectUri));
    assert.equal(url.searchParams.get("scope"), scope);
    assert.match(await service.google.callback(url.searchParams.get("state"), code, undefined) ?? "", /google=connected/);
  };
  await consent(service.google.calendar, "fixture-code", "https://www.googleapis.com/auth/calendar.events.readonly");
  const disconnected = service.start(randomUUID(), 42);
  await result(service, 42, disconnected.requestId);
  assert.equal(service.list(42)[0]?.gmail?.reason, "connect");
  assert.equal(requests.length, 0);

  const cancelled = new URL(service.google.gmail.connect(redirectUri));
  assert.match(await service.google.callback(cancelled.searchParams.get("state"), undefined, "access_denied") ?? "", /google=cancelled/);
  assert.equal(service.settings().google, "connected");
  assert.equal(service.gmailSettings().google, "disconnected");
  await consent(service.google.gmail, "fixture-gmail-code", "https://www.googleapis.com/auth/gmail.readonly");
  assert.equal(service.settings().google, "connected");
  assert.equal(service.gmailSettings().google, "connected");

  service.saveGmailSettings("in:inbox is:unread");
  const requested = service.start(randomUUID(), 42);
  await result(service, 42, requested.requestId);
  const run = service.list(42).find(({ requestId }) => requestId === requested.requestId);
  assert.equal(run?.gmail?.status, "available");
  assert.deepEqual(run.gmail?.candidates.map(({ id }) => id), ["abc001", "abc002"]);
  assert.equal(run.gmail?.candidates[0]?.url, "https://mail.google.com/mail/u/reviewer%40example.test/#all/thread001");
  assert.equal(run.gmail?.query, "in:inbox is:unread");
  assert.ok(!requests.some((path) => path.endsWith(":full")));
  assert.equal(await service.suggestReply(requested.requestId, "missing"), undefined);
  assert.deepEqual(await service.suggestReply(requested.requestId, "abc001"), { text: "Could I confirm Tuesday tomorrow?" });
  assert.equal(requests.filter((path) => path.endsWith(":full")).length, 1);
  assert.equal((await readFile(path)).includes(gmailFixtureExcerpt), false);

  await consent(service.google.gmail, "fixture-gmail-code", "https://www.googleapis.com/auth/gmail.readonly");
  await assert.rejects(service.suggestReply(requested.requestId, "abc001"), /Google connection required/);
  service.saveGmailSettings("subject:disabled");
  const failing = service.start(randomUUID(), 42);
  assert.equal((await result(service, 42, failing.requestId)).status, "available");
  assert.equal(service.list(42).find(({ requestId }) => requestId === failing.requestId)?.gmail?.reason, "api_disabled");
  service.saveGmailSettings("subject:timeout");
  const timedOut = service.start(randomUUID(), 42);
  assert.equal((await result(service, 42, timedOut.requestId)).status, "available");
  assert.equal(service.list(42).find(({ requestId }) => requestId === timedOut.requestId)?.gmail?.reason, "unavailable");
  service.saveGmailSettings("subject:empty");
  const empty = service.start(randomUUID(), 42);
  await result(service, 42, empty.requestId);
  assert.deepEqual(service.list(42).find(({ requestId }) => requestId === empty.requestId)?.gmail, {
    status: "available", query: "subject:empty", candidates: [],
  });
});
