import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { writeFileSync } from "node:fs";

type FixtureOptions = { pages?: string[][]; failedPage?: number; watch?: "available" | "missing-checks" | "moving-head" };
export const watchFixtureHead = "f".repeat(40);

export function gitHubFixture(privateKeyPath: string, calls: string[] = [], discovery: FixtureOptions = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(privateKeyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const appId = "123456";
  let tokens = 0;
  let watched = 0;

  function checkJwt(token: string) {
    const [header, payload, signature, ...extra] = token.split(".");
    assert.ok(header && payload && signature && !extra.length);
    assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    assert.equal(claims.iss, appId);
    assert.ok(claims.iat < Date.now() / 1000 && claims.exp > Date.now() / 1000 && claims.exp - claims.iat <= 600);
    assert.equal(verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, "base64url")), true);
  }

  function pageHeaders(url: URL, page: number, total: number) {
    const next = new URL(url);
    next.searchParams.set("page", String(page + 1));
    return page < total ? { Link: `<${next.href}>; rel="next"` } : undefined;
  }

  const fetch: typeof globalThis.fetch = async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(options?.redirect, "error");
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("accept"), "application/vnd.github+json");
    const token = headers.get("authorization")?.replace(/^Bearer /, "");
    assert.ok(token);
    const path = url.pathname;
    calls.push(path + url.search);
    if (path.endsWith("/installation")) {
      assert.equal(path, "/users/owner/installation");
      assert.equal(options?.method, "GET");
      checkJwt(token);
      return Response.json({ id: 42, account: { login: "Owner", type: "User" } });
    }
    if (path === "/app/installations/42/access_tokens") {
      assert.equal(options?.method, "POST");
      checkJwt(token);
      assert.deepEqual(JSON.parse(String(options?.body)), discovery.watch
        ? { permissions: { pull_requests: "read", checks: "read", statuses: "read" }, repositories: ["app"] }
        : { permissions: { pull_requests: "read" } });
      return Response.json({ token: `fixture-installation-${++tokens}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }

    assert.equal(options?.method, "GET");
    assert.match(token, /^fixture-installation-\d+$/);
    if (discovery.watch && path === "/repos/owner/app/pulls/7") {
      const head = ++watched > 1 && discovery.watch === "moving-head" ? "e".repeat(40) : watchFixtureHead;
      return Response.json({ state: "open", head: { sha: head } });
    }
    const page = Number(url.searchParams.get("page"));
    assert.ok(page >= 1);
    if (discovery.watch && path === `/repos/owner/app/commits/${watchFixtureHead}/check-runs`) {
      assert.equal(url.searchParams.get("filter"), "latest");
      if (discovery.watch === "missing-checks") return Response.json({}, { status: 403 });
      return Response.json({ check_runs: page === 1 ? [
        { name: "Build", status: "completed", conclusion: "failure" },
        { name: "Lint", status: "completed", conclusion: "skipped" },
      ] : [{ name: "Simulator", status: "in_progress" }] }, { headers: pageHeaders(url, page, 2) });
    }
    if (discovery.watch && path === `/repos/owner/app/commits/${watchFixtureHead}/statuses`) {
      return Response.json(page === 1 ? [{ context: "deploy preview", state: "success" }] :
        [{ context: "deploy preview", state: "failure" }], { headers: pageHeaders(url, page, 2) });
    }
    if (path === "/installation/repositories") {
      const pages = discovery.pages ?? [["owner/app", "other/foreign"], ["owner/missing"]];
      if (page === discovery.failedPage) return Response.json({}, { status: 429, headers: { "Retry-After": "60" } });
      return Response.json({ repositories: (pages[page - 1] ?? []).map((name) => ({ full_name: name })) },
        { headers: pageHeaders(url, page, pages.length) });
    }

    assert.match(path, /^\/repos\/owner\/[\w-]+\/pulls$/i);
    assert.equal(url.searchParams.get("state"), "open");
    const name = path.split("/")[3]?.toLowerCase();
    if (name === "missing") return Response.json({}, { status: 404 });
    if (name === "limited") return Response.json({}, { status: 429, headers: { "Retry-After": "60" } });
    if (name === "renew") {
      if (calls.filter((call) => call === path + url.search).length === 1) return Response.json({}, { status: 401 });
      return Response.json([]);
    }
    if (name !== "app") return Response.json([]);
    if (page === 1) {
      return Response.json([
        { number: 7, title: "Review the navigation update", updated_at: "2026-03-08T13:00:00Z",
          requested_reviewers: [{ login: "OwNeR" }] },
        { number: 8, title: "Requested from another person", requested_reviewers: [{ login: "someone-else" }] },
      ], { headers: pageHeaders(url, page, 5) });
    }
    if (page < 5) return Response.json([], { headers: pageHeaders(url, page, 5) });
    return Response.json([
      { number: 10, title: "Review the accessibility changes", updated_at: "2026-03-08T14:00:00Z",
        requested_teams: [{ slug: "front-end", organization: { login: "Owner" } }] },
      { number: 11, title: "Requested from another team", requested_teams: [{ slug: "back-end" }] },
    ]);
  };

  return { credentials: { appId, privateKeyPath }, fetch };
}
