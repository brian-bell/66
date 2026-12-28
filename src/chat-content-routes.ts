import type { FastifyInstance } from "fastify";
import { requestIdPattern } from "../shared/contracts/chat.ts";
import {
  chatFileTypes, isChatImage, maxChatFilePages, maxChatFileSize, maxChatFiles, type UploadChatFile,
} from "../shared/contracts/chat-files.ts";
import {
  maxArtifactTextLength, maxArtifactTitleLength, type CreateArtifact, type ReviseArtifact,
} from "../shared/contracts/chat-artifacts.ts";
import type { ResolveThread } from "./app.ts";
import { type ChatContent } from "./chat-content.ts";

const uuid = { type: "string", pattern: requestIdPattern };
const line = (maxLength: number) => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const positiveId = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const maxEncodedFile = 4 * Math.ceil(maxChatFileSize / 3);

export const partsSchema = {
  type: "object", additionalProperties: false, required: ["version", "items"],
  properties: {
    version: { type: "integer", const: 1 },
    items: { type: "array", minItems: 1, maxItems: maxChatFiles, items: {
      type: "object", additionalProperties: false, required: ["type", "id"], properties: {
        type: { type: "string", const: "file" }, id: uuid,
      },
    } },
  },
};

export function registerChatContentRoutes(app: FastifyInstance, content: ChatContent, resolveThread: ResolveThread, images: boolean,
  deleteFile: (id: string) => Promise<void>) {
  const filePath = "/api/chat/files";
  const artifactPath = "/api/conversations/:threadId/artifacts";
  const idParams = { type: "object", properties: { id: uuid } };
  app.get(filePath, () => ({ files: content.files() }));
  app.post<{ Body: UploadChatFile }>(filePath, {
    bodyLimit: maxEncodedFile + 2048,
    schema: { body: { type: "object", additionalProperties: false, required: ["name", "mimeType", "data"], properties: {
      name: line(180),
      mimeType: { type: "string", enum: chatFileTypes },
      data: { type: "string", minLength: 4, maxLength: maxEncodedFile },
      pages: { type: "array", minItems: 1, maxItems: maxChatFilePages, uniqueItems: true,
        items: { type: "integer", minimum: 1, maximum: 10_000 } },
    } } },
  }, async (request, reply) => {
    if (!images && isChatImage(request.body.mimeType)) return reply.code(422).send({ error: "This model does not accept images." });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.once("close", cancel);
    try {
      const uploaded = await content.upload(request.body, controller.signal);
      return reply.code(201).send(uploaded);
    } catch (error) {
      if (controller.signal.aborted) return;
      throw error;
    } finally {
      reply.raw.removeListener("close", cancel);
    }
  });
  app.get<{ Params: { id: string } }>(`${filePath}/:id`, { schema: { params: idParams } }, (request, reply) => {
    const file = content.file(request.params.id);
    if (!file) return reply.callNotFound();
    return reply.type(file.mimeType).header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()]/g,
      (character) => `%${character.charCodeAt(0).toString(16)}`)}`).send(Buffer.from(file.data));
  });
  app.delete<{ Params: { id: string } }>(`${filePath}/:id`, { schema: { params: idParams } }, async (request, reply) => {
    await deleteFile(request.params.id);
    return reply.code(204).send();
  });
  app.get<{ Params: { threadId: string } }>(artifactPath, async (request, reply) => {
    const thread = await resolveThread(request);
    if (!thread || (await thread.describe()).kind) return reply.callNotFound();
    return { artifacts: content.artifacts(thread.conversationId) };
  });
  app.post<{ Params: { threadId: string }; Body: CreateArtifact }>(artifactPath, {
    bodyLimit: 160_000,
    schema: { body: { type: "object", additionalProperties: false,
      required: ["kind", "sourceTurnId", "title", "text", "requestId"], properties: {
        kind: { type: "string", enum: ["draft", "comparison"] }, sourceTurnId: positiveId, title: line(maxArtifactTitleLength),
        text: line(maxArtifactTextLength), requestId: uuid,
      },
    } },
  }, async (request, reply) => {
    const thread = await resolveThread(request);
    const summary = await thread?.describe();
    if (!thread || summary?.kind || summary?.mode === "temporary" || !await thread.ownsVisibleMessage(request.body.sourceTurnId)) {
      return reply.callNotFound();
    }
    return reply.code(201).send(content.createArtifact(thread.conversationId, request.body));
  });
  app.get<{ Params: { threadId: string; id: string } }>(`${artifactPath}/:id`, { schema: { params: idParams } }, async (request, reply) => {
    const thread = await resolveThread(request);
    if (!thread || (await thread.describe()).kind) return reply.callNotFound();
    return content.artifact(thread.conversationId, request.params.id) ?? reply.callNotFound();
  });
  app.post<{ Params: { threadId: string; id: string }; Body: ReviseArtifact }>(`${artifactPath}/:id`, {
    bodyLimit: 160_000,
    schema: { params: idParams, body: { type: "object", additionalProperties: false, required: ["baseRevision", "requestId"],
      properties: { baseRevision: positiveId, requestId: uuid, text: line(maxArtifactTextLength), undoRevision: positiveId },
      oneOf: [{ required: ["text"] }, { required: ["undoRevision"] }],
    } },
  }, async (request, reply) => {
    const thread = await resolveThread(request);
    if (!thread || (await thread.describe()).kind) return reply.callNotFound();
    return content.reviseArtifact(thread.conversationId, request.params.id, request.body) ?? reply.callNotFound();
  });

}
