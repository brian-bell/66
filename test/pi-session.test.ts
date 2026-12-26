import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { type SubmissionId } from "@earendil-works/pi-durable";
import { openPiSession } from "../src/pi-session.ts";

test("a SQLite backup preserves conversation history and submission IDs", { timeout: 15_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const path = join(directory, "pi.sqlite");
  const restoredPath = join(directory, "restored.sqlite");
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage("Local test reply")]);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };

  const source = await openPiSession(path, models, model);
  const request = { text: "Local test prompt", id: "test-turn-1" };
  let submissionId: SubmissionId;
  try {
    await assert.rejects(openPiSession(path, models, model), /database is locked/);
    source.resume();
    const submission = await source.submit(request.text, request.id);
    submissionId = submission.id;
    assert.equal((await submission.wait(BACKGROUND_CONTEXT)).status, "done");

    using database = new DatabaseSync(path, { readOnly: true });
    await backup(database, restoredPath);
  } finally {
    await source.close();
  }

  const restored = await openPiSession(restoredPath, models, model);
  try {
    restored.resume();
    assert.equal(restored.conversationId, source.conversationId);
    const duplicate = await restored.submit(request.text, request.id);
    assert.equal(duplicate.id, submissionId);
    assert.equal((await duplicate.wait(BACKGROUND_CONTEXT)).status, "done");

    const watch = await restored.watch();
    try {
      const entries = JSON.stringify(watch.value.entries);
      assert.match(entries, /Local test prompt/);
      assert.match(entries, /Local test reply/);
      assert.equal(faux.state.callCount, 1);
    } finally {
      await watch.stop();
    }
  } finally {
    await restored.close();
  }
});
