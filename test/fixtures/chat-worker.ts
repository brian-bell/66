import assert from "node:assert/strict";
import { openPiSession } from "../../src/pi-session.ts";
import { buildApp, host } from "../../src/app.ts";
import { createGateway } from "../../src/gateway.ts";

const [path, port, hold, developmentOrigin] = process.argv.slice(2);
assert.ok(path && port);
const accountId = "a".repeat(32);
const modelId = "test/streaming";
const gateway = createGateway({
  accountId, gatewayId: "explicit-gateway", token: "synthetic-token", modelId, contextWindow: 16_384,
}, async (url, options) => {
  assert.equal(String(url), "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/ai/v1/chat/completions");
  const headers = new Headers(options?.headers);
  assert.equal(headers.get("authorization"), "Bearer synthetic-token");
  assert.equal(headers.get("cf-aig-gateway-id"), "explicit-gateway");
  assert.equal(headers.get("cf-aig-skip-cache"), "true");
  assert.equal(headers.get("cf-aig-collect-log-payload"), "false");
  assert.equal(typeof options?.body, "string");
  const body = JSON.parse(String(options?.body));
  assert.equal(body.model, modelId);
  assert.equal(body.stream, true);
  assert.equal(body.max_completion_tokens, 2048);
  const question = body.messages.at(-1).content;
  const text = question === "Second question" ? "Partial reply"
    : question === "Show streamed reply" ? "Streaming **Markdown**"
    : "Completed reply";
  process.send?.({ question });

  const chunk = (delta: Record<string, string>, finish_reason: "stop" | null = null) => "data: " + JSON.stringify({
    id: "test-response", model: modelId, choices: [{ index: 0, delta, finish_reason }],
  }) + "\n\n";
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(chunk({ role: "assistant", content: text })));
      const finish = () => {
        if (question === "Show streamed reply") {
          controller.enqueue(encoder.encode(chunk({ content: "\n\n`example()`\n\n<script>alert(1)</script>" })));
        }
        controller.enqueue(encoder.encode(chunk({}, "stop") + "data: [DONE]\n\n"));
        controller.close();
      };
      if (question === "Show streamed reply") {
        process.once("message", finish);
      } else if (question !== "Second question" || hold !== "true") {
        finish();
      }
    },
  }), { headers: { "content-type": "text/event-stream" } });
});
const session = await openPiSession(path, gateway.models, gateway.model);
const app = buildApp(Number(port), false, { session, ownerToken: "synthetic-owner-token", developmentOrigin });
session.resume();
await app.listen({ host, port: Number(port) });
process.on("SIGTERM", async () => {
  await app.close();
  process.disconnect?.();
});
process.send?.({ ready: true });
