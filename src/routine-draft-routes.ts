import type { FastifyInstance } from "fastify";
import { parseConversationId } from "../shared/contracts/chat.ts";
import { maxRoutineSourceUrl, maxRoutineWebSources } from "../shared/contracts/routine-web.ts";
import type { RoutineDraft } from "../shared/contracts/routine.ts";
import type { ResolveThread } from "./app.ts";
import type { Briefings } from "./briefings.ts";
import { RoutineConflict } from "./morning-routine.ts";
import { normalizeRoutineDraft, routineDraftSchema } from "./routine-draft.ts";

const path = "/api/conversations/:threadId/routine-drafts/:entryId";
type Params = { threadId: string; entryId: string };
type DraftEdit = { draft: RoutineDraft; revision: number };

export function registerRoutineDraftRoutes(app: FastifyInstance, briefings: Briefings, findThread: ResolveThread) {
  function response({ draft, revision }: DraftEdit, threadId: number, entryId: number) {
    return { draft, revision, preview: briefings.routines.previewDraft(draft, `${threadId}:${entryId}`, revision) };
  }

  app.get<{ Params: Params }>(path, async (request, reply) => {
    const entryId = parseConversationId(request.params.entryId);
    const thread = entryId && await findThread(request);
    if (!entryId || !thread) return reply.callNotFound();
    const draft = await thread.readRoutineDraft(entryId);
    return draft ? response(draft, thread.conversationId, entryId) : reply.callNotFound();
  });

  app.post<{ Params: Params; Body: DraftEdit }>(path, {
    bodyLimit: maxRoutineSourceUrl * maxRoutineWebSources * 2 + 4096,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["draft", "revision"],
      properties: { draft: routineDraftSchema, revision: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
    } },
  }, async (request, reply) => {
    const entryId = parseConversationId(request.params.entryId);
    const thread = entryId && await findThread(request);
    if (!entryId || !thread) return reply.callNotFound();
    const draft = normalizeRoutineDraft(request.body.draft);
    if (!draft) return reply.code(400).send({ error: "Enter a name, valid time zone, days, time, and at least one distinct public URL or integration." });
    try {
      const edited = await thread.editRoutineDraft(entryId, draft, request.body.revision);
      return edited ? response(edited, thread.conversationId, entryId) : reply.callNotFound();
    } catch (error) {
      if (!(error instanceof RoutineConflict)) throw error;
      return reply.code(409).send({ error: error.message });
    }
  });
}
