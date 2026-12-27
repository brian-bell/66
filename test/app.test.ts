import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { test } from "node:test";
import { buildApp } from "../src/app.ts";
import { openPiSession } from "../src/pi-session.ts";
import { maxOwnerProfileLength } from "../shared/contracts/owner-profile.ts";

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

test("About you stores one owner-only profile and refuses text over the approved limit", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-profile-api-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const path = join(directory, "pi.sqlite");
  const authority = "127.0.0.1:3066";
  const ownerToken = "test-owner-profile-key";
  const headers = { host: authority, authorization: `Bearer ${ownerToken}` };
  const url = "/api/settings/profile";
  const profile = "## How I write\nPrefer short paragraphs. Use 🌱 in garden notes.";
  const atLimit = profile + "\n".repeat(maxOwnerProfileLength - [...profile].length);
  async function open() {
    const session = await openPiSession(path, models, model);
    return buildApp(3066, false, { session, ownerToken });
  }
  const app = await open();
  try {
    const save = (value: string) => app.inject({
      method: "POST", url, headers: { ...headers, origin: `http://${authority}` }, payload: { profile: value },
    });
    const initial = await app.inject({ url, headers });
    assert.equal(initial.statusCode, 200);
    assert.deepEqual(initial.json(), { profile: "" });
    const saved = await save(atLimit);
    assert.equal(saved.statusCode, 200);
    assert.deepEqual(saved.json(), { profile: atLimit });
    const tooLong = await save(`${atLimit}a`);
    assert.equal(tooLong.statusCode, 400);
    assert.match(tooLong.json().error, /4,000 characters or fewer/);
    assert.equal((await app.inject({ url, headers: { host: authority } })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url, headers, payload: { profile: "" } })).statusCode, 403);
  } finally {
    await app.close();
  }

  const reopened = await open();
  try {
    const loaded = await reopened.inject({ url, headers });
    assert.equal(loaded.headers["cache-control"], "no-store");
    assert.deepEqual(loaded.json(), { profile: atLimit });
  } finally {
    await reopened.close();
  }
});
