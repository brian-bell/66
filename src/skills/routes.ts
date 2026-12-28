import type { FastifyInstance } from "fastify";
import { parseConversationId } from "../../shared/contracts/chat.ts";
import type { ResearchApproval, ResearchPreview, SkillDraftSave } from "../../shared/contracts/skill.ts";
import type { ResolveThread } from "../app.ts";
import { InvalidSkillDraft, SkillDraftConflict, skillDraftSaveSchema } from "./drafting.ts";
import { InvalidResearchPreview, SkillConflict, type skillRunner } from "./runner.ts";
import { researchApprovalSchema, researchPreviewSchema } from "./approval.ts";

type Params = { threadId: string; entryId: string };

export function registerSkillRoutes(app: FastifyInstance, skills: ReturnType<typeof skillRunner>, findThread: ResolveThread) {
  const base = "/api/conversations/:threadId";
  const draftPath = `${base}/skill-drafts/:entryId`;
  app.get<{ Params: Params }>(draftPath, async (request, reply) => {
    const thread = await findThread(request);
    const entryId = parseConversationId(request.params.entryId);
    if (!thread || entryId === undefined) return reply.callNotFound();
    return await thread.readSkillDraft(entryId) ?? reply.callNotFound();
  });
  app.post<{ Params: Params; Body: SkillDraftSave }>(draftPath, {
    bodyLimit: 32 * 1024, schema: { body: skillDraftSaveSchema },
  }, async (request, reply) => {
    const thread = await findThread(request);
    const entryId = parseConversationId(request.params.entryId);
    if (!thread || entryId === undefined) return reply.callNotFound();
    try {
      return await thread.saveSkillDraft(entryId, request.body) ?? reply.callNotFound();
    } catch (error) {
      if (error instanceof InvalidSkillDraft) return reply.code(400).send({ error: error.message });
      if (error instanceof SkillDraftConflict) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });
  const offerPath = `${base}/skill-offers/:entryId`;
  app.get<{ Params: Params }>(offerPath, async (request, reply) => {
    const thread = await findThread(request);
    const entryId = parseConversationId(request.params.entryId);
    return (thread && entryId && await skills.card(thread.conversationId, entryId)) || reply.callNotFound();
  });
  app.get<{ Params: Params & { evidenceId: string } }>(`${offerPath}/evidence/:evidenceId`, async (request, reply) => {
    const thread = await findThread(request);
    const entryId = parseConversationId(request.params.entryId);
    const { evidenceId } = request.params;
    if (!thread || entryId === undefined || !/^\d+-\d{1,2}$/.test(evidenceId)) return reply.callNotFound();
    return await skills.passage(thread.conversationId, entryId, evidenceId) ?? reply.callNotFound();
  });
  app.put<{ Params: Params; Body: ResearchPreview }>(offerPath, {
    bodyLimit: 64 * 1024, schema: { body: researchPreviewSchema },
  }, async (request, reply) => {
    const thread = await findThread(request);
    const entryId = parseConversationId(request.params.entryId);
    if (!thread || entryId === undefined) return reply.callNotFound();
    try {
      return await skills.edit(thread.conversationId, entryId, request.body) ?? reply.callNotFound();
    } catch (error) {
      if (error instanceof SkillConflict) return reply.code(409).send({ error: error.message });
      if (error instanceof InvalidResearchPreview) return reply.code(400).send({ error: error.message });
      throw error;
    }
  });
  app.post<{ Params: Params; Body: ResearchApproval }>(`${offerPath}/start`, {
    bodyLimit: 1024, schema: { body: researchApprovalSchema }, attachValidation: true,
  }, async (request, reply) => {
    const thread = await findThread(request);
    const entryId = parseConversationId(request.params.entryId);
    if (!thread || entryId === undefined) return reply.callNotFound();
    if (!request.body) return reply.code(409).send({ error: "Review the public requests in an updated client before starting." });
    if (request.validationError) return reply.code(400).send({ error: "A valid preview revision is required." });
    try {
      const card = await skills.start(thread.conversationId, entryId, request.body.revision);
      return card ? reply.code(202).send(card) : reply.callNotFound();
    } catch (error) {
      if (error instanceof SkillConflict) return reply.code(409).send({ error: error.message });
      if (error instanceof InvalidResearchPreview) return reply.code(400).send({ error: error.message });
      throw error;
    }
  });
  app.post<{ Params: Params }>(`${offerPath}/stop`, async (request, reply) => {
    const thread = await findThread(request);
    const entryId = parseConversationId(request.params.entryId);
    if (!thread || entryId === undefined) return reply.callNotFound();
    const card = await skills.card(thread.conversationId, entryId);
    if (!card?.run) return reply.callNotFound();
    await skills.stop(card.run.conversationId, true);
    return await skills.card(thread.conversationId, entryId) ?? reply.callNotFound();
  });
  app.get<{ Params: Params }>(`${base}/skill`, async (request, reply) => {
    const thread = await findThread(request);
    return (thread && await skills.current(thread.conversationId)) ?? reply.callNotFound();
  });
  app.post<{ Params: Params }>(`${base}/skill/stop`, async (request, reply) => {
    const thread = await findThread(request);
    if (!thread || (await thread.describe()).kind !== "skill") return reply.callNotFound();
    return await skills.stop(thread.conversationId) ?? reply.callNotFound();
  });
}
