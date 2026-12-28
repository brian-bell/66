import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openGitHub, validGitHubPreferences } from "../src/github-briefing.ts";
import { gitHubFixture, watchFixtureHead } from "./fixtures/github.ts";

test("GitHub discovers the user's accessible repos on each run and follows all repository and pull request pages", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-github-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls: string[] = [];
  const additional = Array.from({ length: 13 }, (_, i) => `owner/extra-${i}`);
  const discovery: { pages: string[][]; failedPage?: number } = {
    pages: [["owner/app", "other/foreign", ...additional], ["Owner/APP", "owner/missing", "owner/.."]],
  };
  const fixture = gitHubFixture(join(directory, "github.pem"), calls, discovery);
  const github = openGitHub(fixture.credentials, fixture.fetch);
  t.after(() => github.close());

  const preferences = { login: "Owner", teams: ["OWNER/front-end"] };
  const signal = AbortSignal.timeout(4_000);
  assert.equal(validGitHubPreferences(preferences), true);
  assert.equal(validGitHubPreferences({ ...preferences, teams: ["owner/front-end", "OWNER/front-end"] }), false);
  assert.equal(validGitHubPreferences({ ...preferences, login: "owner/.." }), false);
  assert.equal(github.status, "configured");
  const result = await github.collect(preferences, signal);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.coverage, [
    { repository: "Owner/APP", status: "available" },
    ...additional.map((repository) => ({ repository, status: "available" })),
    { repository: "owner/missing", status: "unavailable", reason: "permissions" },
  ]);
  assert.deepEqual(result.reviews.map(({ number, direct, teams, url }) => [number, direct, teams, url]), [
    [10, false, ["owner/front-end"], "https://github.com/Owner/APP/pull/10"],
    [7, true, [], "https://github.com/Owner/APP/pull/7"],
  ]);
  assert.equal(calls.filter((call) => call.endsWith("/access_tokens")).length, 1);
  assert.ok(!calls.some((path) => path.includes("other/foreign")));
  assert.equal(calls.filter((path) => path.startsWith("/installation/repositories")).length, 2);

  discovery.pages = [["owner/renew", "owner/limited"]];
  const next = await github.collect(preferences, signal);
  assert.equal(next.status, "partial");
  assert.deepEqual(next.coverage, [
    { repository: "owner/renew", status: "available" },
    { repository: "owner/limited", status: "unavailable", reason: "rate_limited" },
  ]);
  assert.equal(calls.filter((call) => call.endsWith("/access_tokens")).length, 3);

  discovery.pages = [["owner/extra-0"], ["owner/extra-1"]];
  discovery.failedPage = 2;
  const incomplete = await github.collect(preferences, signal);
  assert.equal(incomplete.status, "partial");
  assert.equal(incomplete.reason, "rate_limited");
  assert.deepEqual(incomplete.coverage, [{ repository: "owner/extra-0", status: "available" }]);

  discovery.pages = [[]];
  const empty = await github.collect(preferences, signal);
  assert.equal(empty.status, "available");
  assert.deepEqual(empty.coverage, []);
});

test("PR checks combine the authorized live check runs and current commit statuses", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-github-watch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls: string[] = [];
  const fixture = gitHubFixture(join(directory, "github.pem"), calls, { watch: "available" });
  const github = openGitHub(fixture.credentials, fixture.fetch);
  t.after(() => github.close());
  const signal = AbortSignal.timeout(4_000);
  const denied = await github.readWatchPullRequest("owner", "unapproved", "app", 7, signal);
  assert.equal(denied.kind, "unavailable");
  assert.equal(calls.length, 0);

  const url = "https://github.com/owner/app/pull/7/checks";
  assert.deepEqual(await github.readWatchPullRequest("owner", "owner", "app", 7, signal), {
    kind: "available", head: watchFixtureHead, url, checks: [
      { name: "Build", status: "failed", url },
      { name: "Simulator", status: "pending", url },
      { name: "deploy preview", status: "passed", url },
    ],
  });
  assert.equal(calls.filter((path) => path === "/repos/owner/app/pulls/7").length, 2);
  assert.equal(calls.filter((path) => path.includes(`/commits/${watchFixtureHead}/`)).length, 4);
});

test("PR watches report gaps when a feed is forbidden or the head moves during a check", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-github-watch-gap-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const watch of ["missing-checks", "moving-head"] as const) {
    const fixture = gitHubFixture(join(directory, `${watch}.pem`), [], { watch });
    const github = openGitHub(fixture.credentials, fixture.fetch);
    try {
      const result = await github.readWatchPullRequest("owner", "owner", "app", 7, AbortSignal.timeout(4_000));
      assert.equal(result.kind, "unavailable");
      assert.match(result.reason, watch === "missing-checks" ? /read permissions/ : /changed during the check/);
    } finally {
      github.close();
    }
  }
});
