import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createGateway } from "../src/gateway.ts";
import { gatewayConfiguration } from "../src/gateway-configuration.ts";
import { openPiSession, type PiThread } from "../src/pi-session.ts";

async function lastAnswer(thread: PiThread) {
  const entry = (await thread.messages()).entries.findLast((item) => item.kind === "pi.assistant");
  const answer = entry?.model?.find((item) => item.role === "assistant");
  assert.equal(answer?.stopReason, "stop");
  return answer.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
}

test("configured gateway can reason over a synthetic calendar and use a saved decision in another chat", async (t) => {
  const gateway = createGateway(gatewayConfiguration(process.env));
  const directory = await mkdtemp(join(tmpdir(), "66-live-"));
  const event = randomUUID().slice(0, 8);
  const decision = randomUUID().slice(0, 8);
  let checked = false;
  const session = await openPiSession(join(directory, "pi.sqlite"), gateway.models, gateway.model,
    undefined, undefined, () => "UTC", { verify: async () => "unreachable" }, {}, undefined,
    async ({ source }) => {
      if (source !== "calendar") return { status: "unavailable" };
      checked = true;
      return { source, status: "available", events: [{ title: "Design review " + event }] };
    });
  t.after(async () => {
    await session.close();
    await rm(directory, { recursive: true, force: true });
  });
  session.resume();
  const turn = await session.submit("Check my live calendar today and give me the code in the design review title.",
    randomUUID(), undefined, session.capabilities.reasoning ? { effort: "high" } : {});
  assert.equal((await turn.wait(BACKGROUND_CONTEXT)).status, "done", "Gateway or tool round trip failed");
  assert.ok(checked, "Calendar tool was not called");
  assert.ok((await lastAnswer(session)).includes(event),
    "The answer did not include the calendar code");
  await session.saveMemory("The project storage decision code is " + decision);
  const thread = await session.getThread(await session.createThread(randomUUID()));
  assert.ok(thread);
  const next = await thread.submit("What project storage decision code did I save? Reply with just the code.", randomUUID());
  assert.equal((await next.wait(BACKGROUND_CONTEXT)).status, "done");
  assert.ok((await lastAnswer(thread)).includes(decision),
    "The answer did not include the saved decision");
});
