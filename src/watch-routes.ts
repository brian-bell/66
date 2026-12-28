import type { FastifyInstance, FastifyReply } from "fastify";
import { parseConversationId, requestIdPattern } from "../shared/contracts/chat.ts";
import type { WatchConfiguration, WatchDraft } from "../shared/contracts/watch.ts";
import type { PiSession, PiThread } from "./pi-session.ts";
import type { ResolveThread } from "./app.ts";
import { stableRoutineRecordId } from "./routine-dispatch.ts";
import { normalizeWatchConfiguration, watchConfigurationSchema } from "./watch-config.ts";
import { WatchConflict, WatchInputError, type Watches } from "./watches.ts";

const collection = "/api/watches";
const draftPath = "/api/conversations/:threadId/watch-drafts/:entryId";
type Params = { threadId: string; entryId: string };
const guid = { type: "string", pattern: requestIdPattern };
const revisionSchema = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const body = (properties: Record<string, unknown>) => ({
  bodyLimit: 8192,
  schema: { body: { type: "object", additionalProperties: false, required: Object.keys(properties), properties } },
});

function reject(error: unknown, reply: FastifyReply) {
  if (error instanceof WatchConflict) return reply.code(409).send({ error: error.message });
  if (error instanceof WatchInputError) return reply.code(400).send({ error: error.message });
  throw error;
}

export function registerWatchRoutes(app: FastifyInstance, watches: Watches, session: PiSession, findThread: ResolveThread) {
  const edits = new Map<string, Promise<unknown>>();
  async function serialize<T>(key: string, action: () => Promise<T>) {
    const current = (edits.get(key) ?? Promise.resolve()).catch(() => undefined).then(action);
    edits.set(key, current);
    try {
      return await current;
    } finally {
      if (edits.get(key) === current) edits.delete(key);
    }
  }

  async function checkedConfiguration(source: unknown) {
    const config = normalizeWatchConfiguration(source);
    if (!config) throw new WatchInputError("Enter a valid source, schedule, time zone, destination, and expiry.");
    if (config.destination.kind === "conversation") {
      const conversation = await session.getThread(config.destination.conversationId);
      const summary = await conversation?.describe();
      if (!summary || summary.mode || summary.kind) {
        throw new WatchInputError("Choose a regular chat or in-app activity as the destination.");
      }
    }
    return config;
  }

  const groupFor = (thread: PiThread, entry: number) => `watch-draft:${thread.conversationId}:${entry}`;
  const draftPreviewId = (group: string, revision: number) => stableRoutineRecordId(`${group}:${revision}`);
  function draftResponse(current: Pick<WatchDraft, "configuration" | "revision">, group: string): WatchDraft {
    const watch = watches.findByGroup(group);
    const preview = watches.findPreview(draftPreviewId(group, current.revision));
    return { ...current, ...(preview && { preview }), ...(watch && { watch }) };
  }

  app.get(collection, () => watches.list());
  app.post<{ Body: { requestId: string; configuration: WatchConfiguration } }>(`${collection}/previews`, body({
    requestId: guid, configuration: watchConfigurationSchema,
  }), async ({ body: input }, reply) => {
    try {
      return await watches.preview(input.requestId, 1, await checkedConfiguration(input.configuration));
    } catch (error) { return reject(error, reply); }
  });
  app.post<{ Body: { previewId: string; revision: number } }>(collection, body({ previewId: guid, revision: revisionSchema }),
    ({ body: input }, reply) => {
      try {
        return reply.code(201).send(watches.start(input.previewId, input.revision));
      } catch (error) { return reject(error, reply); }
    });
  app.get<{ Params: { id: string } }>(`${collection}/:id`, ({ params }, reply) => watches.readWatch(params.id) ?? reply.callNotFound());
  app.post<{ Params: { id: string }; Body: { revision: number } }>(`${collection}/:id/cancel`, body({ revision: revisionSchema }),
    ({ params, body: input }, reply) => {
      try {
        return watches.cancel(params.id, input.revision) ?? reply.callNotFound();
      } catch (error) { return reject(error, reply); }
    });

  app.get<{ Params: Params }>(draftPath, async (request, reply) => {
    const id = parseConversationId(request.params.entryId);
    const thread = id && await findThread(request);
    if (!id || !thread) return reply.callNotFound();
    const current = await thread.readWatchDraft(id);
    return current ? draftResponse(current, groupFor(thread, id)) : reply.callNotFound();
  });

  app.put<{ Params: Params; Body: { revision: number; configuration: WatchConfiguration } }>(draftPath, body({
    revision: revisionSchema, configuration: watchConfigurationSchema,
  }), async (request, reply) => {
    const id = parseConversationId(request.params.entryId);
    const thread = id && await findThread(request);
    if (!id || !thread) return reply.callNotFound();
    const group = groupFor(thread, id);
    try {
      const config = await checkedConfiguration(request.body.configuration);
      const result = await serialize(group, async () => {
        if (watches.findByGroup(group)) throw new WatchConflict("This watch already started. Open the watch to manage it.");
        return thread.editWatchDraft(id, config, request.body.revision);
      });
      return result ? draftResponse(result, group) : reply.callNotFound();
    } catch (error) { return reject(error, reply); }
  });

  app.post<{ Params: Params; Body: { revision: number } }>(`${draftPath}/preview`, body({ revision: revisionSchema }),
    async (request, reply) => {
      const id = parseConversationId(request.params.entryId);
      const thread = id && await findThread(request);
      if (!id || !thread) return reply.callNotFound();
      const group = groupFor(thread, id);
      try {
        const result = await serialize(group, async () => {
          const current = await thread.readWatchDraft(id);
          if (!current) return;
          if (current.revision !== request.body.revision || watches.findByGroup(group)) {
            throw new WatchConflict("This watch draft changed. Review the latest revision.");
          }
          const config = await checkedConfiguration(current.configuration);
          await watches.preview(draftPreviewId(group, current.revision), current.revision, config, group);
          return draftResponse(current, group);
        });
        return result ?? reply.callNotFound();
      } catch (error) { return reject(error, reply); }
    });

  app.post<{ Params: Params; Body: { revision: number; previewId: string } }>(`${draftPath}/start`,
    body({ revision: revisionSchema, previewId: guid }), async (request, reply) => {
      const id = parseConversationId(request.params.entryId);
      const thread = id && await findThread(request);
      if (!id || !thread) return reply.callNotFound();
      const group = groupFor(thread, id);
      try {
        const result = await serialize(group, async () => {
          const current = await thread.readWatchDraft(id);
          if (!current) return;
          const { revision, previewId } = request.body;
          if (current.revision !== revision || previewId !== draftPreviewId(group, revision)) {
            throw new WatchConflict("This watch draft changed. Review the latest preview before starting.");
          }
          watches.start(previewId, revision, group);
          return draftResponse(current, group);
        });
        return result ?? reply.callNotFound();
      } catch (error) { return reject(error, reply); }
    });
}
