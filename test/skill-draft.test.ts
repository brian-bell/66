import { deepResearch } from "../src/skills/deep-research.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import type { SkillDraftCardData, SkillDraftSave, SkillFields, SkillLimits } from "../shared/contracts/skill.ts";
import { buildApp, host } from "../src/app.ts";
import { openPiSession, type PiThread } from "../src/pi-session.ts";
import { enableResearch, nodeSkill, makeNodeSkill } from "./fixtures/skill-draft.ts";

const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const draft = (args: Parameters<typeof fauxToolCall>[1]) => tool("draft_skill", args);

async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), "66-skill-draft-"));
  const path = join(folder, "pi.sqlite");
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const ref = { provider: faux.provider.id, modelId: faux.getModel().id };
  const port = 3210;
  const authority = `${host}:${port}`;
  const options = { ownerToken: "test-owner" };
  const open = () => openPiSession(path, models, ref);
  let session = await open();
  let app = buildApp(port, false, { session, ...options });
  t.after(async () => {
    await app.close();
    await rm(folder, { recursive: true, force: true });
  });
  let turn = 0;
  async function ask(question: string, responses: FauxResponseStep[], thread: PiThread = session) {
    faux.setResponses(responses);
    const submission = await thread.submit(question, `ask-${++turn}`);
    const result = await submission.wait(BACKGROUND_CONTEXT);
    assert.equal(result.status, "done", JSON.stringify(result));
    const watcher = await thread.watch();
    try {
      return watcher.value.entries.filter((entry) => entry.model?.some((message) => message.role === "toolResult"
        && message.toolName === "draft_skill" && !message.isError)).map(({ id }) => id);
    } finally {
      await watcher.stop();
    }
  }
  async function showDraft(question: string, responses: FauxResponseStep[]) {
    const entryId = (await ask(question, responses)).at(-1);
    assert.ok(entryId);
    return `/api/conversations/${session.conversationId}/skill-drafts/${entryId}`;
  }
  function inject(url: string, draftSave?: SkillDraftSave) {
    return app.inject({ url, method: draftSave ? "POST" : "GET", payload: draftSave,
      headers: { host: authority, origin: `http://${authority}`, authorization: `Bearer ${options.ownerToken}` } });
  }
  async function get(url: string) {
    const response = await inject(url);
    assert.equal(response.statusCode, 200, response.body);
    return response.json<SkillDraftCardData>();
  }
  async function save(url: string, payload: SkillDraftSave = {}) {
    const response = await inject(url, payload);
    assert.equal(response.statusCode, 200, response.body);
    const card = response.json<SkillDraftCardData>();
    assert.equal(card.state, "saved");
    return card.saved;
  }
  return { ask, showDraft, inject, get, save, session: () => session, async restart() {
    await app.close();
    session = await open();
    app = buildApp(port, false, { session, ...options });
  } };
}

function skillPrompt(request: Parameters<FauxResponseFactory>[0]) {
  return request.messages.flatMap((message) => message.role === "system" ? [message.sections?.skills] : [])
    .filter((section) => section !== undefined).at(-1) ?? "";
}

const restOfDraft: Omit<SkillFields, "limits"> = nodeSkill;

test("approved skills plan: creation is explicit, and one save makes revision one visible in the next chat", async (t) => {
  const api = await fixture(t);
  const match = "Summarize breaking changes in the Node.js 24 release.";
  const address = await api.showDraft(makeNodeSkill, [(request) => {
    assert.match(skillPrompt(request), /Only draft a skill if the owner asks/);
    assert.match(skillPrompt(request), /Do not suggest saving a reusable request/);
    return draft({ action: "create", changes: restOfDraft });
  }]);
  const pending = await api.get(address);
  assert.equal(pending.state, "ready");
  assert.deepEqual(pending.fields, { ...restOfDraft, limits: { searches: 8, pages: 12, failedReads: 6, turns: 20, milliseconds: 600_000 } });
  const otherId = await api.session().createThread("other-thread");
  const other = await api.session().getThread(otherId);
  assert.ok(other);
  assert.equal((await api.inject(address.replace(`/conversations/${api.session().conversationId}/`, `/conversations/${otherId}/`))).statusCode, 404);
  await api.ask(match, [(request) => {
    assert.doesNotMatch(skillPrompt(request), /Node.js release changes/);
    return fauxAssistantMessage("See the Node.js release notes for breaking changes.");
  }], other);
  const edited: SkillFields = { ...pending.fields, name: "Node.js release highlights", description: "When I ask for Node.js release highlights.",
    instructions: `${pending.fields.instructions} End with a migration checklist.`, abilities: ["read_page", "web_search"],
    limits: { ...pending.fields.limits, pages: 5 } };
  const saves = await Promise.all([api.inject(address, { fields: edited }), api.inject(address, { fields: edited })]);
  assert.deepEqual(saves.map(({ statusCode }) => statusCode).sort(), [200, 409]);
  const accepted = saves.find(({ statusCode }) => statusCode === 200)?.json<SkillDraftCardData>();
  assert.equal(accepted?.state, "saved");
  assert.deepEqual(accepted.saved, { name: edited.name, revision: 1 });
  await api.ask(match, [(request) => {
    assert.match(skillPrompt(request), /"name":"Node.js release highlights","description":"When I ask for Node.js release highlights\."/);
    assert.doesNotMatch(skillPrompt(request), /separate removals from deprecations/i);
    return fauxAssistantMessage("Node.js release highlights is available.");
  }], other);
  await api.restart();
  assert.deepEqual(await api.get(address), accepted);
  const conflict = await api.inject(address, {});
  assert.equal(conflict.statusCode, 409);
  assert.match(conflict.json().error, /already saved.*Reload/);
  const update = await api.showDraft("Change the Node.js release highlights skill name to Node.js highlights.", [(request) => {
    const row = skillPrompt(request).split("\n").find((line) => line.startsWith("["));
    assert.ok(row);
    const skill = (JSON.parse(row) as { name: string; id: string }[]).find(({ name }) => name === edited.name);
    assert.ok(skill);
    return draft({ action: "update", skillId: skill.id, changes: { name: "Node.js highlights" } });
  }]);
  assert.deepEqual((await api.get(update)).fields, { ...edited, name: "Node.js highlights" });
});

test("approved skills plan: saving rejects each over-cap limit rather than clipping it", async (t) => {
  const api = await fixture(t);
  const address = await api.showDraft(makeNodeSkill, [draft({ action: "create", changes: { ...restOfDraft, limits: { searches: 9 } } })]);
  const proposed = await api.get(address);
  assert.equal(proposed.fields.limits.searches, 9);
  const caps = { searches: 8, pages: 12, failedReads: 6, turns: 20, milliseconds: 600_000 };
  const cases: [keyof SkillLimits, string][] = [
    ["searches", "Searches can’t exceed 8 per run."], ["pages", "Usable pages can’t exceed 12 per run."],
    ["failedReads", "Failed reads can’t exceed 6 per run."],
    ["turns", "Model turns can’t exceed 20 per run."], ["milliseconds", "Time (minutes) can’t exceed 10 per run."],
  ];
  for (const [key, error] of cases) {
    const excess = await api.inject(address, { fields: { ...proposed.fields, limits: { ...caps, [key]: caps[key] + 1 } } });
    assert.equal(excess.statusCode, 400);
    assert.deepEqual(excess.json(), { error });
  }
  assert.equal((await api.get(address)).state, "ready");
  await api.save(address, { fields: { ...proposed.fields, limits: caps } });
});

test("approved skills plan: Deep research can change, turn off and be removed; old drafts cannot overwrite it", async (t) => {
  const api = await fixture(t);
  const target = { skillId: "deep-research" };
  const first = await api.showDraft("Turn off Deep research.", [draft({ ...target, action: "disable" })]);
  const sentence = "Prioritize official government sources for public policy questions.";
  const edit = await api.showDraft("Add a preference for official government sources to Deep research.", [
    tool("read_skill_settings", target), (request) => {
      const data = request.messages.findLast((message) => message.role === "toolResult" && message.toolName === "read_skill_settings");
      assert.ok(data && data.role === "toolResult");
      const content = data.content[0];
      assert.ok(content?.type === "text");
      const instructions = JSON.parse(content.text).savedSettings.instructions;
      assert.match(instructions, /Prefer primary sources/);
      return draft({ ...target, action: "update", changes: { instructions: `${instructions} ${sentence}` } });
    },
  ]);
  const updated = await api.get(edit);
  assert.ok(updated.fields.instructions.endsWith(sentence));
  assert.deepEqual(await api.save(edit), { name: "Deep research", revision: deepResearch.revision + 1 });
  const stale = await api.inject(first, {});
  assert.equal(stale.statusCode, 409);
  assert.match(stale.json().error, /skill changed.*Reload/);
  assert.equal((await api.get(first)).state, "stale");
  const off = await api.showDraft("Turn off Deep research now.", [draft({ ...target, action: "disable" })]);
  assert.deepEqual(await api.save(off), { name: "Deep research", revision: deepResearch.revision + 2 });
  const on = await api.showDraft(enableResearch, [(request) => {
    assert.match(skillPrompt(request), /There are no enabled skills/);
    assert.match(skillPrompt(request), /Turned off.*"id":"deep-research"/);
    return draft({ ...target, action: "enable" });
  }]);
  assert.deepEqual(await api.save(on), { name: "Deep research", revision: deepResearch.revision + 3 });
  const remove = await api.showDraft("Remove Deep research from my skills.", [(request) => {
    assert.match(skillPrompt(request), /\n\[.*"id":"deep-research"/);
    assert.doesNotMatch(skillPrompt(request), /There are no enabled skills/);
    return draft({ ...target, action: "remove" });
  }]);
  assert.deepEqual(await api.save(remove), { name: "Deep research", revision: deepResearch.revision + 4 });
  await api.restart();
  await api.ask("What skills do I have?", [(request) => {
    assert.match(skillPrompt(request), /There are no enabled skills/);
    assert.doesNotMatch(skillPrompt(request), /Deep research/);
    return fauxAssistantMessage("There are no saved skills.");
  }]);
});
