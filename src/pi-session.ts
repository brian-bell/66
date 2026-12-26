import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { type Models } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, type Cursor, type ModelRef } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { requestTimeoutMs } from "./gateway.ts";

export async function openPiSession(path: string, models: Models, model: ModelRef) {
  const context = BACKGROUND_CONTEXT;
  const lock = new DatabaseSync(`${path}.writer.sqlite`);
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    throw error;
  }

  try {
    const storage = await openNodeSqliteStorage(path);
    const harness = await Harness.open(storage, {
      models,
      registry: createRegistry(),
      settings: {
        stream: { timeoutMs: requestTimeoutMs, maxRetries: 0, cacheRetention: "none" },
        retry: { enabled: false, maxRetries: 0 },
        compaction: { reserveTokens: 4_096, keepRecentTokens: 8_192, backgroundTokens: 0 },
      },
    }, context);

    try {
      const conversation = await harness.root(context, { agent: { model, maxTurns: 1 } });
      const agent = await conversation.agent(context);
      if (agent.model?.provider !== model.provider || agent.model.modelId !== model.modelId || agent.maxTurns !== 1) {
        await conversation.configure({ model, maxTurns: 1 }, context);
      }
      return {
        conversationId: conversation.id,
        resume: () => harness.resume(),
        closed: harness.closed,
        submit(content: string, requestId: string) {
          return conversation.submit({ type: "input", content, requestId, whenBusy: "reject" }, context);
        },
        watch(signal?: AbortSignal) {
          return conversation.watch(signal ? withAbortSignal(signal, context) : context);
        },
        async *exportJson() {
          const latest = await conversation.entries({ order: "descending" }, 1, undefined, context);
          yield `{"conversationId":${JSON.stringify(conversation.id)},"entries":[`;
          const lastEntry = latest.items[0];
          if (lastEntry) {
            let cursor: Cursor | undefined;
            let separator = "";
            do {
              const page = await conversation.entries({ order: "ascending", maxEntryId: lastEntry.id }, 100, cursor, context);
              for (const entry of page.items) {
                yield separator + JSON.stringify(entry);
                separator = ",";
              }
              cursor = page.next;
            } while (cursor);
          }
          yield "]}\n";
        },
        async close() {
          try {
            await harness.close(context);
          } finally {
            lock.close();
          }
        },
      };
    } catch (error) {
      await harness.close(context).catch(() => {});
      throw error;
    }
  } catch (error) {
    lock.close();
    throw error;
  }
}

export type PiSession = Awaited<ReturnType<typeof openPiSession>>;
