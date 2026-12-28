import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicSourceAddress, readWebPage } from "../src/public-web.ts";
import { openRoutineWeb, readRoutineWebSource, verifyRoutineWebSource } from "../src/routine-web.ts";
import { normalizeRoutineDraft, verifyDraftSources } from "../src/routine-draft.ts";
import { openBriefings } from "../src/briefings.ts";
import { maxWebExcerptChars } from "../shared/contracts/routine-web.ts";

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
  assert.equal(await verifyRoutineWebSource("http://127.0.0.1", async () => assert.fail("Unexpected DNS lookup")), "blocked");
});

test("a web-only preview requires readable text even when the source responds with HTTP 200", async () => {
  const url = "https://nodejs.org/feed";
  const responses = [
    { contentType: "application/pdf", text: "%PDF", status: "unsupported", canEnable: false },
    { contentType: "text/html", text: "<script>boot()</script>", status: "empty", canEnable: false },
    { contentType: "application/rss+xml", text: "<rss><title>New release</title></rss>", status: "readable", canEnable: true },
  ] as const;
  const service = openBriefings({ path: ":memory:", keyPath: "unused", redirectUri: "http://127.0.0.1:3066" });
  try {
    const draft = normalizeRoutineDraft({
      type: "briefing", name: "Node updates", timeZone: "UTC", schedule: { weekdays: [5], localTime: "08:00" },
      sourceIds: [], webSources: [{ url }],
    })!;
    for (const { contentType, text, status, canEnable } of responses) {
      const checked = await verifyDraftSources(draft, {
        verify: (url) => verifyRoutineWebSource(url, async () => ["93.184.215.14"],
          async () => ({ status: 200, contentType, text })),
      });
      const preview = service.routines.previewDraft(checked, status, 0);
      assert.equal(checked.webSources?.[0]?.verification?.status, status);
      assert.equal(preview.canEnable, canEnable);
      if (!canEnable) {
        assert.throws(() => service.routines.createFromDraft(status, checked, 0, preview.version, true), /readable web source/);
        assert.equal(service.routines.forId(status), undefined);
      }
    }
  } finally {
    await service.close();
  }
});

test("a saved web source with a legacy reachability check can be reverified in its schedule preview", async () => {
  const url = "https://nodejs.org/feed";
  const service = openBriefings({
    path: ":memory:", keyPath: "unused", redirectUri: "http://127.0.0.1:3066",
    async verifyWebSource(approvedUrl) {
      assert.equal(approvedUrl, url);
      return "readable";
    },
  });
  try {
    const id = "legacy-web";
    const draft = normalizeRoutineDraft({
      type: "briefing", name: "Node updates", timeZone: "UTC", schedule: { weekdays: [5], localTime: "08:00" },
      sourceIds: [], webSources: [{ url }],
    })!;
    draft.webSources = [{ url, verification: { status: "reachable", checkedAt: "2026-01-01T00:00:00.000Z" } }];
    const { version } = service.routines.previewDraft(draft, id, 0);
    service.routines.createFromDraft(id, draft, 0, version, false);
    const routine = service.routines.forId(id)!;
    assert.equal(routine.preview(draft.schedule).canEnable, false);
    const preview = await service.previewSchedule(id, draft.schedule);
    assert.ok(preview?.canEnable);
    assert.equal(routine.get().webSources?.[0]?.verification?.status, "readable");
    assert.equal(routine.save(draft.schedule, preview.version, true).status, "enabled");
  } finally {
    await service.close();
  }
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
  assert.deepEqual(page, { url, status: "available", title: "Release", excerpt: "Node 42 Issued today & ready." });
  const feed = await readRoutineWebSource(url, signal, resolve, async () => ({
    status: 200, contentType: "application/rss+xml",
    text: "<rss><channel><item><title>New release</title><description><![CDATA[Public release notes]]></description></item></channel></rss>",
  }));
  assert.equal(feed.excerpt, "New release Public release notes");
  const blocked = await readRoutineWebSource(url, signal, resolve,
    async () => ({ status: 302, location: "http://169.254.169.254/latest/" }));
  assert.deepEqual(blocked, { url, status: "unavailable", reason: "blocked" });
});

test("listing and feed sources fetch original articles with publication metadata and mark capped excerpts", async () => {
  const article = "https://nodejs.org/blog/releases/node-42";
  const listing = "https://nodejs.org/blog/releases";
  const feed = "https://nodejs.org/feed";
  const pages = new Map([
    [listing, { status: 200, contentType: "text/html", text: `<main><h2><a href="${article}">Node 42</a></h2></main>` }],
    [feed, { status: 200, contentType: "application/rss+xml", text: `<rss><channel><item><link>${article}</link><title>Node 42</title></item></channel></rss>` }],
    [article, { status: 200, contentType: "text/html", text: '<meta property="article:published_time" content="2026-12-25T12:00:00Z">' +
      `<main>${"release notes ".repeat(maxWebExcerptChars)}</main>` }],
  ]);
  for (const url of [listing, feed]) {
    const result = await readRoutineWebSource(url, undefined, async () => ["93.184.215.14"], async (url) => pages.get(url.href)!);
    assert.equal(result.articles?.length, 1);
    const [original] = result.articles!;
    assert.equal(original?.url, article);
    assert.equal(original?.publishedAt, "2026-12-25T12:00:00Z");
    assert.equal(original?.excerpt?.length, maxWebExcerptChars);
    assert.equal(original?.excerptTruncated, true);
  }
});

test("newer dated article cards take precedence over featured older links", async () => {
  const url = "https://nodejs.org/blog";
  const discovered = await readRoutineWebSource(url, undefined, async () => ["93.184.215.14"], async (requested) => ({
    status: 200, contentType: "text/html", text: requested.href === url
      ? [1, 2, 3, 25].map((day) => `<article><h2><a href="/blog/node-${day}">Release</a></h2><span>December ${day}, 2026</span></article>`).join("")
      : "<article>Original release notes.</article>",
  }));
  assert.deepEqual(discovered.articles?.map(({ url }) => new URL(url).pathname), ["/blog/node-25", "/blog/node-3", "/blog/node-2"]);
});

test("an approval-bound public read checks redirect targets before making a request", async () => {
  const first = "https://example.com/approved";
  const target = "https://example.com/other";
  const requests: string[] = [];
  const redirects: string[] = [];
  const result = await readWebPage(first, undefined, async () => ["8.8.8.8"], async (url) => {
    requests.push(url.href);
    return { status: 302, location: target };
  }, false, async (url) => {
    redirects.push(url);
    return false;
  });
  assert.deepEqual(requests, [first]);
  assert.deepEqual(redirects, [target]);
  assert.equal(result.page.reason, "blocked");
});
