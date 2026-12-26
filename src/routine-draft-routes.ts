import type { FastifyInstance } from "fastify";
import { parseConversationId } from "../shared/contracts/chat.ts";
import { maxRoutineSourceUrl, maxRoutineWebSources } from "../shared/contracts/routine-web.ts";
import type { RoutineDraft } from "../shared/contracts/routine.ts";
import type { ResolveThread } from "./app.ts";
import type { PiSession } from "./pi-session.ts";
import { stableRoutineRecordId } from "./routine-dispatch.ts";
import type { Briefings } from "./briefings.ts";
import { RoutineConflict } from "./morning-routine.ts";
import { normalizeRoutineDraft, routineDraftSchema } from "./routine-draft.ts";

const path = "/api/conversations/:threadId/routine-drafts/:entryId";
type Params = { threadId: string; entryId: string };
type DraftEdit = { draft: RoutineDraft; revision: number };

export function registerRoutineDraftRoutes(app: FastifyInstance, briefings: Briefings, findThread: ResolveThread, session: PiSession) {
  const inFlight = new Map<string, Promise<unknown>>();
  async function withDraft<T>(id: string, action: () => Promise<T>): Promise<T> {
    const result = (inFlight.get(id) ?? Promise.resolve()).catch(() => undefined).then(action);
    inFlight.set(id, result);
    try {
      return await result;
    } finally {
      if (inFlight.get(id) === result) inFlight.delete(id);
    }
  }

  const routineId = (threadId: number, entryId: number) => stableRoutineRecordId(`chat-routine:${threadId}:${entryId}`);
  function response({ draft, revision }: DraftEdit, threadId: number, entryId: number) {
    const id = routineId(threadId, entryId);
    const saved = briefings.routines.forId(id)?.configuration();
    return {
      draft, revision, preview: briefings.routines.previewDraft(draft, id, revision),
      ...(saved && { savedRoutine: { id, status: saved.status } }),
    };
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
      const id = routineId(thread.conversationId, entryId);
      const edited = await withDraft(id, () => {
        if (briefings.routines.forId(id)) throw new RoutineConflict("This draft is already saved. Open the routine to manage it.");
        return thread.editRoutineDraft(entryId, draft, request.body.revision);
      });
      return edited ? response(edited, thread.conversationId, entryId) : reply.callNotFound();
    } catch (error) {
      if (!(error instanceof RoutineConflict)) throw error;
      return reply.code(409).send({ error: error.message });
    }
  });

  app.post<{ Params: Params; Body: { revision: number; version: string; enable: boolean } }>(`${path}/confirm`, {
    bodyLimit: 1024,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["revision", "version", "enable"],
      properties: {
        revision: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        version: { type: "string", pattern: "^[a-f0-9]{64}$" },
        enable: { type: "boolean" },
      },
    } },
  }, async (request, reply) => {
    const entryId = parseConversationId(request.params.entryId);
    const thread = entryId && await findThread(request);
    if (!entryId || !thread) return reply.callNotFound();
    const id = routineId(thread.conversationId, entryId);
    try {
      const routine = await withDraft(id, async () => {
        const current = await thread.readRoutineDraft(entryId);
        if (!current) return;
        const existing = briefings.routines.forId(id);
        if (existing) return existing.get();
        const { revision, version, enable } = request.body;
        if (current.revision !== revision) throw new RoutineConflict("The draft changed. Review the latest preview.");
        briefings.routines.confirmDraft(current.draft, id, revision, version, enable);
        const conversationId = enable ? await session.routineThread({ id, name: current.draft.name }) : null;
        return briefings.routines.createFromDraft(id, current.draft, revision, version, enable, conversationId);
      });
      if (!routine) return reply.callNotFound();
      briefings.checkSchedule();
      return routine;
    } catch (error) {
      if (!(error instanceof RoutineConflict)) throw error;
      return reply.code(409).send({ error: error.message });
    }
  });

}
