import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { UserEntry, type Conversation, type ConversationView, type Cursor, type EntryId, type EntryRecord } from "@earendil-works/pi-durable";
import type { ChatMessage, ConversationSummary, Transcript } from "../shared/contracts/chat.ts";
import { routineSourceUrl } from "../shared/contracts/routine-web.ts";
import { BriefingQuestion } from "./briefing-context.ts";
import { displayUserContent } from "./chat-content.ts";
import { ChatContinuation, continuationSuffix, type ChatContinuationData } from "./chat-revisions.ts";
import { routineDraftResult } from "./routine-draft.ts";
import { skillDraftResult } from "./skills/drafting.ts";
import { skillOffer } from "./skills/invoking.ts";
import { literalMarkdown, researchContinuationText } from "./skills/research.ts";
import { SkillAnswer } from "./skills/runner.ts";
import { WatchAlertEntry, watchDraftResult } from "./watch-draft.ts";

const context = BACKGROUND_CONTEXT;

function projectMessages(entries: readonly EntryRecord[], isSkill: boolean,
  continuation?: ChatContinuationData, interrupted?: Set<number>): ChatMessage[] {
  return entries.flatMap((entry): ChatMessage[] => {
    if (ChatContinuation.is(entry)) {
      continuation = entry.data;
      return [];
    }
    if (entry.kind === "pi.user" || BriefingQuestion.is(entry)) continuation = undefined;
    if (BriefingQuestion.is(entry)) {
      return [{ id: entry.id, role: "user", text: entry.data.text, incomplete: false, briefing: entry.data.briefing }];
    }
    if (SkillAnswer.is(entry)) {
      return [{ id: entry.id, role: "assistant", text: "", incomplete: false, skillReport: entry.data }];
    }
    if (WatchAlertEntry.is(entry)) {
      const url = routineSourceUrl(entry.data.url);
      return [{ id: entry.id, role: "assistant", incomplete: false, watchAlert: true,
        text: literalMarkdown(entry.data.text) + (url ? ` [Source](<${url}>)` : "") }];
    }
    if (watchDraftResult(entry)) return [{ id: entry.id, role: "assistant", text: "", incomplete: false, watchDraft: true }];
    if (isSkill && entry.kind === "pi.assistant") return [];
    if (skillOffer(entry)) return [{ id: entry.id, role: "assistant", text: "", incomplete: false, skillOffer: true }];
    if (skillDraftResult(entry)) return [{ id: entry.id, role: "assistant", text: "", incomplete: false, skillDraft: true }];
    const routine = routineDraftResult(entry);
    if (routine && "draft" in routine && routine.draft) {
      return [{ id: entry.id, role: "assistant", text: "", incomplete: false, routineDraft: true }];
    }
    if (routine && "error" in routine) {
      return [{ id: entry.id, role: "assistant", text: "I couldn’t draft that briefing. Check the days, local time, time zone, and sources. Web sources need distinct public URLs.", incomplete: false }];
    }
    return (entry.model ?? []).flatMap((message) => {
      if (entry.kind !== "pi.user" && entry.kind !== "pi.assistant") return [];
      if (message.role !== "user" && message.role !== "assistant") return [];
      if (isSkill && researchContinuationText(message) !== undefined) return [];
      const visible = message.role === "user" ? displayUserContent(message.content) : {
        text: message.content.map((block) => block.type === "text" ? block.text : "").join(""),
      };
      const image = message.role === "user" && Array.isArray(message.content)
        ? message.content.find((part) => part.type === "image") : undefined;
      const toolUse = message.role === "assistant" && message.stopReason === "toolUse";
      if (toolUse && !visible.text.trim()) return [];
      const incomplete = message.role === "assistant" && message.stopReason !== "stop" && !toolUse;
      const continued = message.role === "assistant" ? continuation : undefined;
      const text = continued ? continuationSuffix(continued.prefix, visible.text) : visible.text;
      return [{
        id: entry.id,
        role: message.role,
        ...visible,
        text,
        ...(image && (image.mimeType === "image/jpeg" || image.mimeType === "image/png") &&
          { image: { mimeType: image.mimeType, data: image.data } }),
        incomplete,
        ...(incomplete && message.role === "assistant" && { completion: message.stopReason === "aborted" && !interrupted?.has(entry.id) ? "stopped"
          : message.stopReason === "length" ? "length" : "failed" }),
        ...(continued && { continuationOf: continued.entryId }),
      }];
    });
  });
}

export function openChatTranscript(conversation: Conversation, readKind: () => Promise<ConversationSummary["kind"]>) {
  async function entriesBefore(before?: number) {
    const page = await conversation.entries({ order: "descending",
      ...(before && { maxEntryId: (before - 1) as EntryId }) }, 60, undefined, context);
    return { entries: page.items.toReversed(), before: page.next ? page.items.at(-1)?.id : undefined };
  }

  async function priorContinuation(before?: EntryId) {
    if (before === undefined || before <= 1) return;
    let cursor: Cursor | undefined;
    do {
      const page = await conversation.entries({ order: "descending", maxEntryId: (before - 1) as EntryId }, 50, cursor, context);
      for (const entry of page.items) {
        if (ChatContinuation.is(entry)) return entry.data;
        if (UserEntry.is(entry) || BriefingQuestion.is(entry)) return;
      }
      cursor = page.next;
    } while (cursor);
  }

  async function interruptedPartials(entries: readonly EntryRecord[]) {
    const converted = entries.filter((entry) => entry.byTaskId !== undefined &&
      entry.model?.some((message) => message.role === "assistant" && message.stopReason === "aborted"));
    if (!converted.length) return;
    return conversation.commit(async (tx) => {
      const failed = new Set<number>();
      for (const entry of converted) {
        const task = await tx.task(entry.byTaskId!);
        if (task?.state.outcome?.status === "failed") failed.add(entry.id);
      }
      return failed;
    }, context);
  }

  async function project(view: Pick<ConversationView, "entries" | "before">, isSkill: boolean): Promise<Transcript> {
    const [preceding, interrupted] = await Promise.all([
      priorContinuation(view.entries[0]?.id), interruptedPartials(view.entries),
    ]);
    return { messages: projectMessages(view.entries, isSkill, preceding, interrupted), earlier: view.before !== undefined };
  }

  async function* history(order: "ascending" | "descending", before?: number) {
    if (before === 1) return;
    const latest = before === undefined
      ? (await conversation.entries({ order: "descending" }, 1, undefined, context)).items[0]?.id
      : (before - 1) as EntryId;
    if (latest === undefined) return;
    let cursor: Cursor | undefined;
    do {
      const page = await conversation.entries({ order, maxEntryId: latest }, 100, cursor, context);
      yield page.items;
      cursor = page.next;
    } while (cursor);
  }

  return {
    entriesBefore,
    async watch(signal: AbortSignal) {
      const kind = await readKind();
      const watch = await conversation.watch(withAbortSignal(signal, context));
      let lastEntries: ConversationView["entries"] | undefined;
      return {
        kind,
        async read() {
          const view = watch.value;
          if (view.entries === lastEntries) return { view };
          const transcript = await project(view, kind === "skill");
          lastEntries = view.entries;
          return { view, transcript };
        },
        start(onChange: () => Promise<void>) {
          watch.start(async (call) => { if (call.kind === "value") await onChange(); });
        },
        stop: () => watch.stop(),
        closed: watch.closed,
      };
    },
    transcript: {
      async page(before?: number): Promise<Transcript> {
        const isSkill = await readKind() === "skill";
        let cursor = before;
        while (cursor !== 1) {
          const page = await entriesBefore(cursor);
          const result = await project(page, isSkill);
          if (result.messages.length || !page.before) return result;
          cursor = page.before;
        }
        return { messages: [], earlier: false };
      },
      async around(entryId: number): Promise<Transcript | undefined> {
        const isSkill = await readKind() === "skill";
        const selected = entryId as EntryId;
        const limit = 30;
        const [older, newer] = await Promise.all([
          conversation.entries({ order: "descending", maxEntryId: selected }, limit, undefined, context),
          conversation.entries({ order: "ascending", minEntryId: selected }, limit + 1, undefined, context),
        ]);
        if (older.items[0]?.id !== selected) return;
        const result = await project({
          entries: [...older.items.toReversed(), ...newer.items.slice(1)],
          before: older.next ? older.items.at(-1)?.id : undefined,
        }, isSkill);
        if (result.messages.some(({ id }) => id === entryId)) return { ...result, later: newer.next !== undefined };
      },
      async contains(entryId: number): Promise<boolean> {
        const selected = entryId as EntryId;
        const { items } = await conversation.entries({ minEntryId: selected, maxEntryId: selected }, 1, undefined, context);
        if (items[0]?.id !== selected) return false;
        return projectMessages(items, await readKind() === "skill").length > 0;
      },
      async search(text: string, before?: number): Promise<Transcript> {
        const isSkill = await readKind() === "skill";
        const query = text.trim().normalize("NFKC").toLowerCase();
        const messages: ChatMessage[] = [];
        for await (const page of history("descending", before)) {
          const visible = await project({ entries: page.toReversed() }, isSkill);
          for (const message of visible.messages.toReversed()) {
            if (!message.text.normalize("NFKC").toLowerCase().includes(query)) continue;
            if (messages.length === 40) return { messages, earlier: true };
            messages.push(message);
          }
        }
        return { messages, earlier: false };
      },
      async *exportMessages(): AsyncGenerator<ChatMessage> {
        const isSkill = await readKind() === "skill";
        for await (const entries of history("ascending")) {
          const { messages } = await project({ entries }, isSkill);
          yield* messages;
        }
      },
    },
  };
}
