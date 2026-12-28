import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  configure, defineDoc, defineDocFamily, defineEntry, UserEntry,
  type Conversation, type ConversationId, type EntryId, type EntryRecord, type Harness,
} from "@earendil-works/pi-durable";
import type { ChatRevision, ChatRevisionAccepted } from "../shared/contracts/chat.ts";
import { ChatControlConflict } from "./chat-controls.ts";
import { chatEffort } from "./chat-effort.ts";
import { ChatScope, InternalBriefing } from "./chat-scope.ts";

const context = BACKGROUND_CONTEXT;

export const ChatBranch = defineDoc<{ source: number }>({
  kind: "66.chat-branch", scope: "conversation", history: "latest", fork: "initial",
  version: 1, initial: () => ({ source: 0 }), checkpointWhen: () => true,
});

const RevisionReceipt = defineDocFamily<{ conversationId: number; fingerprint: string }, null>({
  kind: "66.chat-revision", family: true, scope: "session", version: 1,
  initial: () => ({ conversationId: 0, fingerprint: "" }), checkpointWhen: () => true,
});

export type ChatContinuationData = { entryId: number; prefix: string };
export const ChatContinuation = defineEntry<ChatContinuationData>("66.chat-continuation");

const continuationInstruction = "Continue your immediately preceding answer from where it was cut short. Return only the missing remainder, without repeating prior text or recapping it. Preserve its formatting and numbering.";

function primaryAssistant(entry: EntryRecord | undefined) {
  return entry?.kind === "pi.assistant" ? entry.model?.find((message) => message.role === "assistant") : undefined;
}

export function answerText(entry: EntryRecord | undefined) {
  return primaryAssistant(entry)?.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("") ?? "";
}

export function continuationSuffix(prefix: string, output: string, partial = false) {
  const normalized = output.trimStart();
  const prior = prefix.trim();
  if (prior && normalized.startsWith(prior)) return normalized.slice(prior.length).trimStart();
  if (partial && prior.startsWith(normalized)) return "";
  const minimumOverlap = 32;
  const maximumOverlap = Math.min(prior.length, normalized.length, 4_096);
  for (let length = maximumOverlap; length >= minimumOverlap; length--) {
    if (prior.endsWith(normalized.slice(0, length))) return normalized.slice(length).trimStart();
  }
  return output;
}

export async function reviseChat(harness: Harness, conversation: Conversation, revision: ChatRevision,
  prepare: (branch: Conversation) => Promise<void>, reasoning: boolean): Promise<ChatRevisionAccepted | undefined> {
  const revisionKey = "66.chat-revision:" + revision.requestId;
  const entryId = revision.entryId as EntryId;
  const target = (await conversation.entries({ minEntryId: entryId, maxEntryId: entryId }, 1, undefined, context)).items[0];
  const assistant = primaryAssistant(target);
  if (!target || revision.action === "edit" && !UserEntry.is(target)
      || revision.action === "regenerate" && !assistant
      || revision.action === "continue" && assistant?.stopReason !== "length") return;
  const conversationId = conversation.id;
  if (revision.action === "continue") {
    await prepare(conversation);
    const submissionId = await conversation.commit(async (tx) => {
      const existing = await tx.submissionByRequest(conversationId, revisionKey);
      if (existing) {
        const stored = existing.entry && await tx.entry(ChatContinuation, existing.entry);
        if (stored && stored.data.entryId === revision.entryId) return existing.id;
        throw new ChatControlConflict("That request ID was already used for another reply.");
      }
      if (await tx.latestEntryId(conversationId) !== entryId) throw new ChatControlConflict("Continue the latest cut-short reply.");
      return conversation.admit(tx, {
        type: "input", requestId: revisionKey, whenBusy: "reject", content: continuationInstruction,
        entry: { kind: ChatContinuation.kind, data: { entryId, prefix: answerText(target) } },
      });
    }, context);
    return { conversationId, submissionId };
  }

  const fingerprint = createHash("sha256").update(JSON.stringify([revision.action, revision.entryId, revision.text])).digest("hex");
  const predecessor = entryId > 1 && revision.action !== "branch"
    ? (await conversation.entries({ maxEntryId: (entryId - 1) as EntryId }, 1, undefined, context)).items[0]?.id
    : undefined;
  if (revision.action === "regenerate" && !predecessor) return;
  const at = revision.action === "branch" ? entryId : predecessor;
  const branchId = await conversation.commit(async (tx) => {
    const receipt = await tx.doc(RevisionReceipt, `${conversationId}:${revision.requestId}`, null);
    if (receipt.conversationId) {
      if (receipt.fingerprint !== fingerprint) throw new ChatControlConflict("That request ID was already used for a different revision.");
      return receipt.conversationId;
    }
    const created = at
      ? await tx.forkConversation(conversationId, at, { ownership: { kind: "ownerless" } })
      : await tx.createConversation({ ownership: { kind: "ownerless" } });
    (await tx.doc(ChatBranch, created.id)).source = conversationId;
    const scope = await tx.doc(ChatScope, conversationId);
    if (scope.mode) {
      Object.assign(await tx.doc(ChatScope, created.id), scope);
      await tx.doc(InternalBriefing, created.id);
    }
    receipt.conversationId = created.id;
    receipt.fingerprint = fingerprint;
    return created.id;
  }, context);

  if (revision.action === "branch") return { conversationId: branchId };
  const branch = await harness.conversation(branchId as ConversationId, context);
  if (!branch) throw new Error("Missing conversation branch");
  await prepare(branch);
  const original = target.model?.find((message) => message.role === "user")?.content;
  const edited = revision.text!;
  const content = Array.isArray(original) && original[0]?.type === "text"
    ? [{ type: "text" as const, text: edited }, ...original.slice(1)]
    : edited;
  const submissionId = await branch.commit(async (tx) => {
    const existing = await tx.submissionByRequest(branch.id, revisionKey);
    if (existing) return existing.id;
    if (revision.action === "regenerate") return branch.admit(tx, { type: "continue", requestId: revisionKey });
    await configure(tx, branch.id, { thinkingLevel: reasoning ? chatEffort(edited) : null });
    return branch.admit(tx, { type: "input", content, requestId: revisionKey, whenBusy: "reject" });
  }, context);
  const submission = await harness.submission(submissionId, context);
  const entry = await submission?.status(context);
  return { conversationId: branchId, submissionId, entryId: entry?.entry };
}
