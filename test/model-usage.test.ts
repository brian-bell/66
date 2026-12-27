import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { createGateway } from "../src/gateway.ts";
import { startGatewayBilling } from "../src/gateway-billing.ts";
import { meteredLog, meteredModel, meteredQuestion, meteredUsage } from "./fixtures/cloudflare-stream.ts";
import { openModelUsage, usageRange } from "../src/model-usage.ts";

test("the approved 30-day rollup follows briefing dates across a month end and daylight saving", () => {
  const now = Date.parse("2026-11-18T13:00:00Z");
  assert.deepEqual(usageRange({ period: "30d" }, now, "America/New_York"), {
    from: Date.parse("2026-10-20T04:00:00Z"), to: now,
  });
  assert.deepEqual(usageRange({ period: "last-month" }, now, "America/New_York"), {
    from: Date.parse("2026-10-01T04:00:00Z"), to: Date.parse("2026-11-01T04:00:00Z"),
  });
});

function gatewayReply(logId: string) {
  const base = { id: "chatcmpl-local", model: meteredModel };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "2, 3, 5" }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { ...base, choices: [], usage: meteredUsage },
  ];
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { headers: { "content-type": "text/event-stream", "cf-aig-log-id": logId } });
}

const settings = { accountId: "a".repeat(32), gatewayId: "sixtysix", token: "test-run-token", modelId: meteredModel, contextWindow: 16_384 };
const clock = () => Date.parse("2026-12-27T04:27:00Z");
const interval = { from: clock() - 1000, to: clock() + 1000 };

test("the approved usage ledger counts a repeated gateway log once and reads its estimate without billing attribution", { timeout: 5_000 }, async () => {
  const logId = randomUUID();
  const store = openModelUsage(":memory:", clock);
  const gateway = createGateway(settings, async () => gatewayReply(logId), undefined,
    { store, logReady: () => {}, onError: () => assert.fail("Usage write failed") });
  let logRead: (() => void) | undefined;
  const read = new Promise<void>((resolve) => { logRead = resolve; });
  let billing: ReturnType<typeof startGatewayBilling> | undefined;
  try {
    const model = gateway.models.getModel(gateway.model.provider, gateway.model.modelId)!;
    for (let i = 0; i < 2; i++) {
      const result = await gateway.models.completeSimple(model, { messages: [{ role: "user", content: meteredQuestion, timestamp: clock() }] });
      assert.equal(result.stopReason, "stop");
    }
    assert.equal(store.rollup(interval, "America/New_York").total.requests, 1);
    billing = startGatewayBilling(settings, "test-read-token", store, () => "America/New_York", () => {}, async (url, options) => {
      if (!String(url).includes("/logs/")) return new Response(null, { status: 404 });
      assert.equal(String(url), `https://api.cloudflare.com/client/v4/accounts/${settings.accountId}/ai-gateway/gateways/sixtysix/logs/${logId}`);
      assert.equal(new Headers(options?.headers).get("authorization"), "Bearer test-read-token");
      logRead?.();
      return Response.json({ success: true, result: meteredLog });
    }, clock);
    await read;
    await billing.close();
    billing = undefined;
    const report = store.rollup(interval, "America/New_York");
    assert.equal(report.models[0]?.estimatedUsd, meteredLog.cost);
    assert.equal(report.actual.usd, null);
  } finally {
    await billing?.close();
    store.close();
  }
});

test("the approved purpose list includes the durable harness’s compaction request", { timeout: 5_000 }, async () => {
  const store = openModelUsage(":memory:", clock);
  const purposes: string[] = [];
  const gateway = createGateway(settings, async (_, options) => {
    purposes.push(new Headers(options?.headers).get("cf-aig-metadata") ?? "");
    return gatewayReply(randomUUID());
  }, undefined, { store, logReady: () => {}, onError: () => assert.fail("Usage write failed") });
  const context = BACKGROUND_CONTEXT;
  const harness = await Harness.open(new MemoryStorage(), { models: gateway.models,
    registry: createRegistry(), settings: { compaction: { keepRecentTokens: 16, reserveTokens: 4_096, backgroundTokens: 0 } } }, context);
  try {
    const conversation = await harness.root(context, { agent: { model: gateway.model } });
    harness.resume();
    for (const id of ["first", "second"]) {
      const submission = await conversation.submit({ type: "input", content: meteredQuestion, requestId: id }, context);
      assert.equal((await submission.wait(context)).status, "done");
    }
    const task = await conversation.compact(undefined, context);
    await harness.waitForTask(task, context);
    assert.deepEqual(purposes.map((value) => JSON.parse(value)), [
      { app: "66", purpose: "chat" }, { app: "66", purpose: "chat" }, { app: "66", purpose: "compaction" },
    ]);
    assert.equal(store.rollup(interval, "America/New_York").purposes.find(({ purpose }) => purpose === "compaction")?.requests, 1);
  } finally {
    try { await harness.close(context); } finally { store.close(); }
  }
});
