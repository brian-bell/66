import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import {
  configure, defineDoc, defineExtension, GenerationTask, hook, InboxDoc, LiveDoc,
  type Conversation, type ConversationId, type Harness, type LiveState, type SubmissionId, type Tx,
} from "@earendil-works/pi-durable";
import type { ChatControl, ChatControlItem, ChatControls } from "../shared/contracts/chat.ts";
import { chatEffort } from "./chat-effort.ts";

const context = BACKGROUND_CONTEXT;
const maxPending = 12;
const recentItems = 30;

type ControlItem = ChatControlItem & { submissionId?: number; attempts?: number; released?: true };
type ControlsDoc = {
  epoch: string;
  paused: boolean;
  items: ControlItem[];
};

const Controls = defineDoc<ControlsDoc>({
  kind: "66.chat-controls",
  scope: "conversation",
  history: "latest",
  fork: "initial",
  version: 1,
  initial: () => ({ epoch: "", paused: false, items: [] }),
  checkpointWhen: () => true,
});

export class ChatControlConflict extends Error {}

const pending = (item: ControlItem) => item.status === "queued" && item.submissionId === undefined;

function nextRequestId(item: ControlItem) {
  item.attempts = (item.attempts ?? 0) + 1;
  return `66.chat-control:${item.requestId}:${item.attempts}`;
}

export function chatControls(getHarness: () => Harness, reasoning: boolean) {
  const epoch = randomUUID();

  function paused(doc: ControlsDoc, live?: LiveState) {
    return doc.items.some(pending) && (doc.paused || doc.epoch !== epoch || Boolean(live?.runFailure && !live.run));
  }

  async function reconcile(tx: Tx, doc: ControlsDoc) {
    for (const item of doc.items.filter(({ submissionId, status }) => submissionId !== undefined && status === "queued")) {
      const record = await tx.submission(item.submissionId as SubmissionId);
      if (record?.entry !== undefined) {
        item.entryId = record.entry;
        if (item.targetSubmissionId !== undefined) {
          const target = await tx.submission(item.targetSubmissionId as SubmissionId);
          item.status = target?.status === "done" && (record.status !== "done" || target.answer !== record.answer)
            ? "sent" : "applied";
        } else {
          item.status = "sent";
        }
      } else if (record?.status === "unanswered") {
        delete item.submissionId;
        doc.paused = true;
      }
    }
  }

  async function withdrawSteers(tx: Tx, conversationId: ConversationId, doc: ControlsDoc) {
    const native = new Map(doc.items.filter((item) => item.status === "queued" && item.submissionId !== undefined)
      .map((item) => [item.submissionId, item]));
    if (!native.size) return;
    const inbox = await tx.doc(InboxDoc, conversationId);
    for (let index = inbox.items.length - 1; index >= 0; index--) {
      const queued = inbox.items[index]!;
      const item = native.get(queued.id);
      if (!item) continue;
      inbox.items.splice(index, 1);
      tx.settleSubmission(queued.id, { status: "unanswered", reason: "aborted" });
      delete item.submissionId;
    }
  }

  async function drain(conversation: Conversation, tx: Tx, doc: ControlsDoc, live: LiveState, resume = false) {
    if (live.run || (!resume && paused(doc, live))) return;
    const item = doc.items.find(pending);
    if (!item) return;
    if (!resume && item.kind === "steer" && !item.released) {
      doc.paused = true;
      return;
    }
    await configure(tx, conversation.id, { thinkingLevel: reasoning ? chatEffort(item.text) : null });
    item.submissionId = await conversation.admit(tx, {
      type: "input", content: item.text, requestId: nextRequestId(item), whenBusy: "reject",
    });
  }

  const extension = defineExtension({
    name: "66.chat-controls",
    hooks: [hook(GenerationTask, {
      async afterTools(_answer, _results, api, scoped) {
        const conversation = await getHarness().conversation(api.conversationId, scoped);
        if (!conversation) return;
        for (;;) {
          const applied = await conversation.commit(async (tx) => {
            const live = await tx.doc(LiveDoc, conversation.id);
            if (live.run?.taskId !== api.taskId) return false;
            const doc = await tx.doc(Controls, conversation.id);
            if (paused(doc, live)) return false;
            const item = doc.items.find((item) => pending(item) && item.kind === "steer" && item.targetSubmissionId === live.run?.inputs[0]);
            if (!item) return false;
            item.submissionId = await conversation.admit(tx, {
              type: "input", content: item.text, requestId: nextRequestId(item),
              whenBusy: "steer", whenIdle: "reject",
            });
            return true;
          }, scoped);
          if (!applied) break;
        }
      },
      async onRunEnd(end, api, scoped) {
        const existing = await api.snapshot(Controls, api.conversationId, scoped);
        if (!existing?.items.some(({ status }) => status === "queued")) return;
        const conversation = await getHarness().conversation(api.conversationId, scoped);
        if (!conversation) return;
        const answer = end.kind === "answered" ? (await api.entry(end.answer, scoped))?.model?.[0] : undefined;
        await conversation.commit(async (tx) => {
          const doc = await tx.doc(Controls, conversation.id);
          const live = await tx.doc(LiveDoc, conversation.id);
          await reconcile(tx, doc);
          if (end.kind === "unanswered" || end.cut || answer?.role === "assistant" && answer.stopReason === "length") {
            await withdrawSteers(tx, conversation.id, doc);
            if (doc.items.some(pending)) doc.paused = true;
          } else {
            await drain(conversation, tx, doc, live);
          }
        }, scoped);
      },
    })],
  });

  return {
    extension,
    async watch(conversationId: ConversationId, signal: AbortSignal) {
      const scoped = withAbortSignal(signal, context);
      const harness = getHarness();
      if (!await harness.snapshot(Controls, conversationId, scoped)) {
        await harness.commit(async (tx) => { await tx.doc(Controls, conversationId); }, scoped);
      }
      return harness.watchDoc(Controls, conversationId, scoped);
    },
    async pauseRecovered(id: ConversationId) {
      if (!(await getHarness().snapshot(Controls, id, context))?.items.some((item) => item.status === "queued")) return;
      await getHarness().commit(async (tx) => {
        const doc = await tx.doc(Controls, id);
        await reconcile(tx, doc);
        await withdrawSteers(tx, id, doc);
        doc.paused = doc.items.some(pending);
      }, context);
    },
    async read(conversationId: ConversationId): Promise<ChatControls | undefined> {
      const doc = await getHarness().snapshot(Controls, conversationId, context);
      if (!doc?.items.length) return;
      return getHarness().commit(async (tx) => {
        const current = await tx.doc(Controls, conversationId);
        const live = await tx.doc(LiveDoc, conversationId);
        await reconcile(tx, current);
        const visible = new Set(current.items.slice(-recentItems).map(({ requestId }) => requestId));
        return {
          paused: paused(current, live),
          items: current.items.filter((item) => pending(item) || visible.has(item.requestId))
            .map(({ submissionId: _submissionId, attempts: _attempts, released: _released, ...item }) => item),
        };
      }, context);
    },
    async update(conversation: Conversation, control: ChatControl) {
      await conversation.commit(async (tx) => {
        const doc = await tx.doc(Controls, conversation.id);
        const live = await tx.doc(LiveDoc, conversation.id);
        await reconcile(tx, doc);
        if (control.action === "resume") {
          doc.epoch = epoch;
          doc.paused = false;
          for (const item of doc.items.filter(pending)) item.released = true;
          await drain(conversation, tx, doc, live, true);
          return;
        }
        const existing = doc.items.find(({ requestId }) => requestId === control.requestId);
        if (control.action === "cancel" && existing?.status === "cancelled") return;
        if (control.action === "edit" || control.action === "cancel") {
          if (!existing || !pending(existing)) throw new ChatControlConflict("This message is no longer editable.");
          if (control.action === "edit") existing.text = control.text;
          else existing.status = "cancelled";
          return;
        }
        if (existing) return;
        if (doc.items.filter(pending).length >= maxPending) throw new ChatControlConflict("The follow-up queue is full.");
        if (control.action === "steer") {
          const target = await tx.submission(control.targetSubmissionId as SubmissionId);
          if (target?.conversationId !== conversation.id || target.type === "write" ||
              live.run && live.run.inputs[0] !== target.id && target.status === "placed") {
            throw new ChatControlConflict("That reply cannot be corrected.");
          }
        }
        if (!doc.items.some(pending)) {
          doc.epoch = epoch;
          doc.paused = false;
        }
        doc.items.push({
          requestId: control.requestId, kind: control.action === "steer" ? "steer" : "followUp",
          status: "queued", text: control.text,
          ...(control.action === "steer" && { targetSubmissionId: control.targetSubmissionId }),
        });
        if (control.action === "steer" && live.run?.inputs[0] !== control.targetSubmissionId) doc.paused = true;
        if (control.action === "queue") await drain(conversation, tx, doc, live);
      }, context);
      return await this.read(conversation.id) ?? { paused: false, items: [] };
    },
    async stop(conversation: Conversation, submissionId: number) {
      const run = await conversation.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, conversation.id);
        if (live.run?.inputs[0] !== submissionId) return;
        const doc = await tx.doc(Controls, conversation.id);
        await withdrawSteers(tx, conversation.id, doc);
        doc.paused = true;
        return live.run.taskId;
      }, context);
      return run !== undefined && await getHarness().abortTask(run, context) === "marked";
    },
  };
}
