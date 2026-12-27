import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../src/app.ts";

test("health is read-only and accepts only the configured loopback authority", async (t) => {
  const app = buildApp(3066);
  t.after(() => app.close());

  const headers = { host: "127.0.0.1:3066" };
  const health = await app.inject({ url: "/healthz", headers });
  assert.equal(health.statusCode, 200);
  assert.deepEqual(health.json(), { status: "ok" });
  assert.equal(health.headers["cache-control"], "no-store");

  const foreignHost = await app.inject({ url: "/healthz", headers: { host: "example.test" } });
  assert.equal(foreignHost.statusCode, 400);

  const mutation = await app.inject({ method: "POST", url: "/healthz", headers });
  assert.equal(mutation.statusCode, 404);
});

test("health accepts the configured HTTPS authority including its port", async (t) => {
  const origin = new URL("https://example.test:8443");
  const app = buildApp(3066, false, undefined, origin);
  t.after(() => app.close());

  const health = await app.inject({ url: "/healthz", headers: { host: origin.host } });
  assert.equal(health.statusCode, 200);

  const wrongPort = await app.inject({ url: "/healthz", headers: { host: origin.hostname } });
  assert.equal(wrongPort.statusCode, 400);
});
