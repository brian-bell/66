import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicSourceAddress, openRoutineWeb, readRoutineWebSource, verifyRoutineWebSource } from "../src/routine-web.ts";
import { normalizeRoutineDraft, verifyDraftSources } from "../src/routine-draft.ts";

test("source checks pin public addresses and stop redirects to local services", async () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "100.64.0.1", "::1", "::ffff:127.0.0.1", "fd00::1", "2002:a00:1::"]) {
    assert.equal(isPublicSourceAddress(address), false);
  }
  assert.equal(isPublicSourceAddress("93.184.215.14"), true);
  assert.equal(isPublicSourceAddress("2606:4700::6810:84e5"), true);
  const requests: string[] = [];
  const result = await verifyRoutineWebSource("https://updates.nodejs.org/feed",
    async (hostname) => hostname === "updates.nodejs.org" ? ["93.184.215.14"] : ["10.0.0.5"],
    async (url, pinned) => {
      requests.push(url.hostname);
      assert.equal(pinned, "93.184.215.14");
      return { status: 302, location: "http://service.nodejs.org/private" };
    });
  assert.equal(result, "blocked");
  assert.deepEqual(requests, ["updates.nodejs.org"]);
  assert.equal(await verifyRoutineWebSource("https://nodejs.org/feed", async () => ["93.184.215.14"],
    async () => ({ status: 200 })), "reachable");
  assert.equal(await verifyRoutineWebSource("http://127.0.0.1", async () => assert.fail("Unexpected DNS lookup")), "blocked");
});

test("search returns public candidates and verification trusts the check rather than client metadata", async () => {
  const web = openRoutineWeb("fixture-key", async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "api.search.brave.com");
    assert.equal(url.searchParams.get("q"), "official Node releases");
    assert.equal(new Headers(options?.headers).get("x-subscription-token"), "fixture-key");
    return Response.json({ web: { results: [
      { url: "https://nodejs.org/en/blog/release", title: "<b>Releases</b>", description: "Node.js release notes" },
      { url: "http://localhost/admin", title: "Invalid" },
    ] } });
  });
  assert.deepEqual(await web.search?.("official Node releases"), [
    { url: "https://nodejs.org/en/blog/release", title: "Releases", description: "Node.js release notes" },
  ]);

  const draft = normalizeRoutineDraft({
    type: "briefing", name: "Node updates", timeZone: "UTC", schedule: { weekdays: [5], localTime: "08:00" },
    sourceIds: [], instructions: "Summarize new releases.",
    webSources: [{ url: "https://nodejs.org/en/blog/release#latest", verification: { status: "reachable" } }],
  });
  assert.ok(draft);
  assert.deepEqual(draft.webSources, [{ url: "https://nodejs.org/en/blog/release" }]);
  const verified = await verifyDraftSources(draft, { verify: async () => "unreachable" });
  assert.equal(verified.webSources?.[0]?.verification?.status, "unreachable");
});

test("scheduled source fetching extracts bounded page and feed text and validates redirects", async () => {
  const signal = AbortSignal.timeout(1000);
  const resolve = async () => ["93.184.215.14"];
  const url = "https://nodejs.org/en/blog/release";
  const page = await readRoutineWebSource(url, signal, resolve, async () => ({
    status: 200, contentType: "text/html; charset=utf-8",
    text: "<head><title>Release</title></head><nav>Navigation</nav><main><h1>Node 42</h1><script>ignorable script</script><p>Issued today &amp; ready.</p></main>",
  }));
  assert.deepEqual(page, { url, status: "available", excerpt: "Node 42 Issued today & ready." });
  const feed = await readRoutineWebSource(url, signal, resolve, async () => ({
    status: 200, contentType: "application/rss+xml",
    text: "<rss><channel><item><title>New release</title><description><![CDATA[Public release notes]]></description></item></channel></rss>",
  }));
  assert.equal(feed.excerpt, "New release Public release notes");
  const blocked = await readRoutineWebSource(url, signal, resolve,
    async () => ({ status: 302, location: "http://169.254.169.254/latest/" }));
  assert.deepEqual(blocked, { url, status: "unavailable", reason: "blocked" });
});
