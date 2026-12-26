import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { type Models } from "@earendil-works/pi-ai/models";
import {
  configure, createRegistry, defineDoc, defineDocFamily, defineEntry, Harness, ROOT_CONVERSATION_ID, UserEntry,
  type Conversation, type ConversationId, type Cursor, type ModelRef,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type ConversationList, type ConversationSummary } from "../shared/contracts/chat.ts";
import type { BriefingReference } from "../shared/contracts/briefing.ts";
import {
  briefingFollowUps, briefingSnapshot, BriefingQuestion, summaryInstructions, type ReadBriefing, type SummarizeBriefing,
} from "./briefing-context.ts";
import { createRoutineWakeExtension } from "./pi-routine-wake.ts";
import type { RoutineWake } from "./routine-dispatch.ts";
import { requestTimeoutMs } from "./gateway.ts";

const context = BACKGROUND_CONTEXT;
const maxTurns = 1;
const ConversationTitle = defineEntry<{ title: string; kind?: "briefing"; routineId?: string }>("66.conversation-title");
const InternalBriefing = defineDoc<{ hidden: boolean }>({
  kind: "66.internal-briefing",
  scope: "conversation",
  history: "latest",
  fork: "initial",
  version: 1,
  initial: () => ({ hidden: true }),
  checkpointWhen: () => true,
});

const ConversationRequest = defineDocFamily<{ conversationId: number | null }, null>({
  kind: "66.conversation-request",
  family: true,
  scope: "session",
  version: 1,
  initial: () => ({ conversationId: null }),
  checkpointWhen: () => true,
});

async function describe(conversation: Conversation): Promise<ConversationSummary> {
  const id = conversation.id;
  if (id === ROOT_CONVERSATION_ID) return { id, title: "Conversation", isRoot: true };

  let cursor: Cursor | undefined;
  do {
    const page = await conversation.entries({ order: "ascending" }, 20, cursor, context);
    const named = page.items.find(ConversationTitle.is);
    if (named) return { id, title: named.data.title, isRoot: false, kind: named.data.kind ?? "briefing",
      ...(named.data.routineId && { routineId: named.data.routineId }) };
    const user = page.items.find(UserEntry.is)?.model?.find((message) => message.role === "user");
    if (user) {
      const content = typeof user.content === "string" ? user.content
        : user.content.map((block) => block.type === "text" ? block.text : "").join("");
      const title = content.replace(/\s+/g, " ").trim();
      return { id, title: title.length > 60 ? title.slice(0, 60).trimEnd() + "…" : title || "New conversation", isRoot: false };
    }
    cursor = page.next;
  } while (cursor);
  return { id, title: "New conversation", isRoot: false };
}

async function configureModel(conversation: Conversation, model: ModelRef) {
  const agent = await conversation.agent(context);
  if (agent.model?.provider !== model.provider || agent.model.modelId !== model.modelId || agent.maxTurns !== maxTurns) {
    await conversation.configure({ model, maxTurns }, context);
  }
}

function openThread(conversation: Conversation, model: ModelRef, followUps: ReturnType<typeof briefingFollowUps>) {
  return {
    conversationId: conversation.id,
    describe: () => describe(conversation),
    async submit(content: string, requestId: string, briefing?: BriefingReference) {
      await configureModel(conversation, model);
      if (briefing) {
        const agent = await conversation.agent(context);
        if (!agent.extensions.some(({ name }) => name === followUps.name)) {
          await conversation.configure({ extensions: { add: [followUps] }, compaction: { enabled: false } }, context);
        }
      }
      return conversation.submit({
        type: "input", content, requestId, whenBusy: "reject",
        entry: briefing && { kind: BriefingQuestion.kind, data: { text: content, briefing } },
      }, context);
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
  };
}

export async function openPiSession(path: string, models: Models, model: ModelRef, readBriefing: ReadBriefing = () => undefined,
  onRoutineWake: (wake: RoutineWake) => void = () => {}) {
  const lock = new DatabaseSync(`${path}.writer.sqlite`);
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    throw error;
  }

  try {
    const storage = await openNodeSqliteStorage(path);
    const registry = createRegistry();
    const followUps = briefingFollowUps(readBriefing);
    registry.install(followUps);
    const routineWake = createRoutineWakeExtension(onRoutineWake);
    registry.install(routineWake.extension);
    const harness = await Harness.open(storage, {
      models,
      registry,
      settings: {
        extensions: [],
        stream: { timeoutMs: requestTimeoutMs, maxRetries: 0, cacheRetention: "none" },
        retry: { enabled: false, maxRetries: 0 },
        compaction: { reserveTokens: 4_096, keepRecentTokens: 8_192, backgroundTokens: 0 },
      },
    }, context);

    try {
      const root = await harness.root(context, { agent: { model, maxTurns } });
      await configureModel(root, model);

      async function allocateThread(key: string, purpose?: "briefing" | "summary", routine?: { id: string; name: string }) {
        return harness.commit(async (tx) => {
          const receipt = await tx.doc(ConversationRequest, key, null);
          if (receipt.conversationId !== null) return receipt.conversationId;
          const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
          await configure(tx, conversation.id, { model, maxTurns });
          if (purpose === "briefing") await tx.appendEntry(ConversationTitle, conversation.id, {
            data: routine ? { title: routine.name, kind: "briefing", routineId: routine.id } : { title: "Morning briefing", kind: "briefing" },
          });
          if (purpose === "summary") {
            await configure(tx, conversation.id, {
              instructions: summaryInstructions,
              extensions: [],
              compaction: { enabled: false },
            });
            await tx.doc(InternalBriefing, conversation.id);
          }
          receipt.conversationId = conversation.id;
          return conversation.id;
        }, context);
      }

      const summarizeBriefing: SummarizeBriefing = async (run, signal) => {
        const scoped = withAbortSignal(signal, context);
        const requestId = `briefing-summary:${run.requestId}`;
        const id = await allocateThread(requestId, "summary");
        const conversation = await harness.conversation(id as ConversationId, scoped);
        if (!conversation) throw new Error("Briefing summary conversation is unavailable");
        await configureModel(conversation, model);
        const submission = await conversation.submit({
          type: "input",
          content: JSON.stringify(briefingSnapshot(run)),
          requestId,
          whenBusy: "reject",
        }, scoped);
        const result = await submission.wait(scoped);
        if (result.status !== "done" || !result.answer) throw new Error("Briefing summary did not finish");
        const entry = await harness.commit((tx) => tx.entry(result.answer), scoped);
        const answer = entry?.conversationId === id && entry.model?.find((message) => message.role === "assistant");
        if (!answer || answer.stopReason !== "stop") throw new Error("Briefing summary was incomplete");
        const text = answer.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("").trim();
        if (!text) throw new Error("Briefing summary was empty");
        return text.slice(0, 800);
      };

      return {
        ...openThread(root, model, followUps),
        resume: () => harness.resume(),
        armRoutineWake: (wake: RoutineWake | null) => routineWake.arm(harness, root, wake),
        closed: harness.closed,
        async getThread(id: number) {
          const record = await harness.commit((tx) => tx.conversation(id as ConversationId), context);
          if (!record || record.owner || record.parent || await harness.snapshot(InternalBriefing, record.id, context)) return undefined;
          const conversation = await harness.conversation(record.id, context);
          return conversation && openThread(conversation, model, followUps);
        },
        async listThreads(): Promise<ConversationList> {
          const conversations: ConversationSummary[] = [];
          let cursor: Cursor | undefined;
          do {
            const page = await harness.commit((tx) => tx.scanConversations({ order: "descending" }, 100, cursor), context);
            for (const record of page.items) {
              if (record.owner || record.parent || await harness.snapshot(InternalBriefing, record.id, context)) continue;
              const conversation = await harness.conversation(record.id, context);
              if (conversation) conversations.push(await describe(conversation));
            }
            cursor = page.next;
          } while (cursor);
          return { rootId: root.id, conversations };
        },
        createThread(requestId: string) {
          return allocateThread(`chat:${requestId}`);
        },
        summarizeBriefing,
        routineThread(routine: { id: string; name: string }) {
          return allocateThread(`briefing:${routine.id}`, "briefing", routine);
        },
        async briefingThread() {
          const id = await allocateThread("briefing", "briefing");
          using database = new DatabaseSync(`${path}.host.sqlite`);
          database.exec("CREATE TABLE IF NOT EXISTS briefing_thread (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), conversation_id INTEGER NOT NULL)");
          database.prepare(`
            INSERT INTO briefing_thread (singleton, conversation_id) VALUES (1, ?)
            ON CONFLICT (singleton) DO UPDATE SET conversation_id = excluded.conversation_id
            WHERE conversation_id != excluded.conversation_id
          `).run(id);
          return id;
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
export type PiThread = ReturnType<typeof openThread>;
