import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { morningBriefingId, morningBriefingName } from "../shared/contracts/routine.ts";
import { openPiSession } from "../src/pi-session.ts";
import { skillOffer } from "../src/skills/invoking.ts";
import { researchQuestion } from "./fixtures/research.ts";

test("approved skills plan: a reopened chat lists the single seed and offers an unavailable skill without starting it", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "66-skill-seed-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "pi.sqlite");
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  await (await openPiSession(path, models, model)).close();
  const session = await openPiSession(path, models, model);
  t.after(() => session.close());
  const question = "What skills do I have?";
  faux.setResponses([(request) => {
    const skills = request.messages.find((message) => message.role === "system")?.sections?.skills;
    const list = skills?.split("\n").find((line) => line.startsWith("["));
    assert.ok(list);
    assert.deepEqual(JSON.parse(list), [{ id: "deep-research", name: "Deep research", description: "When I ask for in-depth research.",
      unavailable: "Web search needs BRAVE_SEARCH_API_KEY." }]);
    return fauxAssistantMessage("Deep research is for in-depth research. Its search key is not configured.");
  }, fauxAssistantMessage(fauxToolCall("run_skill", { skillId: "deep-research" }), { stopReason: "toolUse" }),
  (request) => {
    const tools = request.messages.flatMap((message) => message.role === "system" ? message.toolsAdded ?? [] : []);
    assert.equal(tools.some(({ name }) => name === "run_skill"), false);
    assert.doesNotMatch(JSON.stringify(request.messages), /<skills>/);
    return fauxAssistantMessage("Consult the saved briefing for its findings.");
  }]);
  const list = await session.submit(question, "list-skills");
  assert.equal((await list.wait(BACKGROUND_CONTEXT)).status, "done");
  const result = await session.submit(researchQuestion, "offer-research");
  await result.wait(BACKGROUND_CONTEXT);
  const watch = await session.watch();
  try {
    assert.ok(watch.value.entries.some((entry) => JSON.stringify(entry.model).includes("Deep research is for in-depth research")));
    const entry = watch.value.entries.find(skillOffer);
    assert.ok(entry);
    assert.deepEqual(await session.skills.card(session.conversationId, entry.id), {
      offer: { name: "Deep research", question: researchQuestion, unavailable: "Web search needs BRAVE_SEARCH_API_KEY." },
    });
    await assert.rejects(session.skills.start(session.conversationId, entry.id), /Web search needs BRAVE_SEARCH_API_KEY/);
  } finally { await watch.stop(); }
  const id = await session.routineThread({ id: morningBriefingId, name: morningBriefingName });
  const briefing = await session.getThread(id);
  assert.ok(briefing);
  const reply = await briefing.submit(question, "briefing-question");
  assert.equal((await reply.wait(BACKGROUND_CONTEXT)).status, "done");
  assert.deepEqual((await session.listThreads()).conversations.map(({ kind }) => kind), ["briefing", undefined]);
});
