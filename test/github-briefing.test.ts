import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openGitHub, validGitHubPreferences } from "../src/github-briefing.ts";
import { gitHubFixture } from "./fixtures/github.ts";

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
