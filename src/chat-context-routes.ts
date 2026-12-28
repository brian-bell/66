import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  requestIdPattern, type ConversationScope, type CreateMemory, type MemorySource, type ProjectInput, type UpdateMemory,
} from "../shared/contracts/chat.ts";
import { ChatContentError } from "./chat-content.ts";
import type { PiSession } from "./pi-session.ts";

const uuid = { type: "string", pattern: requestIdPattern };
const numericId = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const baseRevision = { ...numericId, minimum: 0 };
const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const source = {
  type: "object", additionalProperties: false, required: ["conversationId", "entryId"],
  properties: { conversationId: numericId, entryId: numericId },
};
const ids = (items: object, maxItems: number) => ({ type: "array", uniqueItems: true, maxItems, items });
const projectProperties = { name: text(80), conversationIds: ids(numericId, 40), memoryIds: ids(uuid, 100), fileIds: ids(uuid, 40) };
const projectKeys = Object.keys(projectProperties);
const params = { type: "object", properties: { id: uuid } };

export const scopeProperties = { mode: { type: "string", enum: ["temporary", "project"] }, projectId: uuid };

export function conversationScope({ mode, projectId }: ConversationScope) {
  if ((mode === "project") !== Boolean(projectId)) {
    throw new ChatContentError(422, "Choose a project for project mode.");
  }
  return mode ? { mode, ...(projectId && { projectId }) } : undefined;
}

export function registerChatContextRoutes(app: FastifyInstance, session: PiSession, jsonRequest: (request: FastifyRequest) => boolean) {
  async function resolveSource(input: MemorySource | undefined) {
    if (!input) return;
    const thread = await session.getThread(input.conversationId);
    const result = await thread?.memorySource(input.entryId);
    if (!result) throw new ChatContentError(422, "Select a visible source turn from a saved conversation.");
    return result;
  }

  async function saveProject(input: ProjectInput, edit?: { id: string; baseRevision: number }) {
    await Promise.all(input.conversationIds.map(async (id) => {
      const thread = await session.getThread(id);
      const summary = await thread?.describe();
      if (!summary || summary.kind || summary.mode === "temporary" || summary.projectId && summary.projectId !== edit?.id) {
        throw new ChatContentError(422, "A selected conversation is unavailable in this project.");
      }
    }));
    return session.saveProject({ ...input, name: input.name.trim() }, edit);
  }

  app.get("/api/chat/memories", () => session.readMemories());
  app.post<{ Body: CreateMemory }>("/api/chat/memories", {
    bodyLimit: 8192,
    schema: { body: { type: "object", required: ["text"], additionalProperties: false,
      properties: { text: text(1000), kind: { type: "string", enum: ["preference", "decision"] },
        topic: text(80), source, projectId: uuid } } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const input = request.body;
    if (Boolean(input.kind) !== Boolean(input.topic)) throw new ChatContentError(422, "Choose a memory type and topic.");
    const from = await resolveSource(input.source);
    if (input.projectId && from?.projectId && input.projectId !== from.projectId) {
      throw new ChatContentError(422, "Select a source in this project.");
    }
    const projectId = input.projectId ?? from?.projectId;
    return session.saveMemory({
      text: input.text.trim(),
      ...(input.kind && { kind: input.kind, topic: input.topic!.trim() }),
      ...(from && { source: from.source }),
      ...(projectId && { projectId }),
    });
  });
  app.patch<{ Params: { id: string }; Body: UpdateMemory }>("/api/chat/memories/:id", {
    bodyLimit: 8192,
    schema: { params, body: { type: "object", additionalProperties: false, required: ["text", "baseRevision"],
      properties: { text: text(1000), baseRevision, source } } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const input = request.body;
    const from = await resolveSource(input.source);
    return session.reviseMemory(request.params.id, input.text.trim(), input.baseRevision, from?.source, from?.projectId);
  });
  app.delete<{ Params: { id: string } }>("/api/chat/memories/:id", { schema: { params } },
    (request) => session.forgetMemory(request.params.id));

  app.get("/api/chat/projects", () => session.readProjects());
  app.post<{ Body: ProjectInput }>("/api/chat/projects", {
    bodyLimit: 16384,
    schema: { body: { type: "object", additionalProperties: false, required: projectKeys, properties: projectProperties } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    return saveProject(request.body);
  });
  app.patch<{ Params: { id: string }; Body: ProjectInput & { baseRevision: number } }>("/api/chat/projects/:id", {
    bodyLimit: 16384,
    schema: { params, body: { type: "object", additionalProperties: false, required: [...projectKeys, "baseRevision"],
      properties: { ...projectProperties, baseRevision } } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const { baseRevision: editRevision, ...input } = request.body;
    return saveProject(input, { id: request.params.id, baseRevision: editRevision });
  });
}
