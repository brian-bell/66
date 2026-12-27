import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { createGateway } from "../src/gateway.ts";
import { meteredModel, meteredUsage } from "./fixtures/cloudflare-stream.ts";

async function requestCompaction(repetitions: number) {
  const caps: number[] = [];
  const gateway = createGateway({ accountId: "a".repeat(32), gatewayId: "fixture", token: "fixture-token",
    modelId: meteredModel, contextWindow: 16_384 }, async (_, options) => {
    const { purpose } = JSON.parse(new Headers(options?.headers).get("cf-aig-metadata") ?? "{}");
    if (purpose === "compaction") caps.push(JSON.parse(String(options?.body)).max_completion_tokens);
    const base = { id: "chatcmpl-local", model: meteredModel };
    const chunks = [
      { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { ...base, choices: [], usage: meteredUsage },
    ];
    return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n",
      { headers: { "content-type": "text/event-stream" } });
  });
  const context = BACKGROUND_CONTEXT;
  const harness = await Harness.open(new MemoryStorage(), { models: gateway.models, registry: createRegistry(),
    settings: { compaction: { reserveTokens: 4_096, keepRecentTokens: 8_192, backgroundTokens: 0 } } }, context);
  try {
    const conversation = await harness.root(context, { agent: { model: gateway.model, maxTurns: 1 } });
    harness.resume();
    for (let turn = 0; turn < 4; turn++) {
      const submission = await conversation.submit({ type: "input",
        content: `Turn ${turn}: ${"lorem ipsum dolor sit amet ".repeat(repetitions)}`, requestId: `q${turn}` }, context);
      assert.equal((await submission.wait(context)).status, "done");
    }
    const task = await conversation.compact(undefined, context);
    const { state } = await harness.waitForTask(task, context);
    assert.equal(state.outcome?.status, "completed");
    assert.equal(caps.length, 1);
    return caps[0]!;
  } finally {
    await harness.close(context);
  }
}

// The upgrade evaluation's reference transcript compacts once at a 16,384-token context window.
test("the approved pi upgrade gives compaction more than 3,276 output tokens, with less room for longer input", { timeout: 5_000 }, async (t) => {
  const referenceCap = await requestCompaction(450);
  const longerInputCap = await requestCompaction(500);
  t.diagnostic(`Gateway max_completion_tokens: reference=${referenceCap}, longer input=${longerInputCap}`);
  assert.ok(Number.isInteger(referenceCap) && referenceCap > 3_276);
  assert.ok(Number.isInteger(longerInputCap) && longerInputCap < referenceCap);
});
