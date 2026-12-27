import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { openPiSession } from "../src/pi-session.ts";
import { morningBriefingId, morningBriefingName } from "../shared/contracts/routine.ts";

test("the approved harness logging emits one metadata-only line when a briefing hook throws and the turn completes", async (t) => {
  await using directory = await mkdtempDisposable(join(tmpdir(), "66-harness-report-"));
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage("Your design review starts at 9 AM.")]);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const warn = t.mock.method(console, "warn");
  const session = await openPiSession(join(directory.path, "pi.sqlite"), models, model, () => {
    throw new Error("Could not read calendar event: Confidential budget review\nAttendees: Finance leads");
  });

  try {
    session.resume();
    const id = await session.routineThread({ id: morningBriefingId, name: morningBriefingName });
    const thread = await session.getThread(id);
    assert.ok(thread);
    const turn = await thread.submit("When is my design review?", "design-review-follow-up", {
      requestId: "morning-briefing", requestedAt: "2026-12-26T13:00:00Z", timeZone: "America/New_York",
    });
    assert.equal((await turn.wait(BACKGROUND_CONTEXT)).status, "done");
    assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args), [
      ['Pi harness report {"kind":"extension_error","taskKind":"pi.generation","extension":"66.briefing-follow-ups"}'],
    ]);
  } finally {
    await session.close();
  }
});
