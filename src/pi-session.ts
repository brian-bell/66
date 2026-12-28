import { ChatContentError, displayUserContent, openChatContent, type ChatContent } from "./chat-content.ts";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { type Models } from "@earendil-works/pi-ai/models";
import {
  configure, createRegistry, defineDocFamily, defineEntry, Harness, LiveDoc, ROOT_CONVERSATION_ID, UserEntry,
  type Conversation, type ConversationId, type Cursor, type EntryId, type EntryRecord, type LiveState, type ModelRef, type Tx,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type ChatControl, type ChatRevision, type ConversationList, type ConversationScope, type ConversationSummary, type Turn } from "../shared/contracts/chat.ts";
import { chatControls } from "./chat-controls.ts";
import { ChatBranch, ChatContinuation, reviseChat } from "./chat-revisions.ts";
import type { BriefingReference } from "../shared/contracts/briefing.ts";
import {
  briefingFollowUps, briefingSnapshot, BriefingQuestion, summaryInstructions, type ReadBriefing, type SummarizeBriefing,
} from "./briefing-context.ts";
import { briefingSummaryProfile, SummaryProfileLeak, type SummaryProfilePolicy } from "./briefing-summary-profile.ts";
import { briefingSummaryUsage } from "./gateway-purpose.ts";
import { createRoutineWakeExtension } from "./pi-routine-wake.ts";
import type { RoutineWake } from "./routine-dispatch.ts";
import { RoutineDraftEdit, routineDraftResult, routineDrafting, verifyDraftSources } from "./routine-draft.ts";
import { openRoutineWeb, type RoutineWeb } from "./routine-web.ts";
import { RoutineConflict } from "./morning-routine.ts";
import { morningBriefingId, type RoutineDraft } from "../shared/contracts/routine.ts";
import { requestTimeoutMs } from "./gateway.ts";
import { OwnerProfileDoc, ownerProfileExtension } from "./owner-profile.ts";
import type { SkillWeb } from "./skills/abilities.ts";
import { skillDrafting, skillDrafts } from "./skills/drafting.ts";
import { invoking } from "./skills/invoking.ts";
import { skillRunner } from "./skills/runner.ts";
import { seedSkills } from "./skills/store.ts";
import { chatEffort } from "./chat-effort.ts";
import { chatCompactionRecovery } from "./chat-compaction.ts";
import { chatSources, type ReadChatSource } from "./chat-sources.ts";
import { chatMemory, memoryStore } from "./chat-memory.ts";
import { ChatProjects, ChatScope, InternalBriefing } from "./chat-scope.ts";
import { WatchAlertEntry, WatchDeliveryReceipt, WatchDraftEdit, watchDraftResult, watchDrafting } from "./watch-draft.ts";
import type { WatchAlert, WatchConfiguration } from "../shared/contracts/watch.ts";
import { WatchConflict } from "./watches.ts";

const context = BACKGROUND_CONTEXT;
const maxTurns = 1;
const chatTurns = 12;
const ConversationTitle = defineEntry<{ title: string; kind?: "briefing" | "skill"; routineId?: string }>("66.conversation-title");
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
      const { text: content } = displayUserContent(user.content);
      const title = content.replace(/\s+/g, " ").trim();
      return { id, title: title.length > 60 ? title.slice(0, 60).trimEnd() + "…" : title || "New conversation", isRoot: false };
    }
    cursor = page.next;
  } while (cursor);
  return { id, title: "New conversation", isRoot: false };
}

async function configureModel(conversation: Conversation, model: ModelRef, turns = maxTurns) {
  const agent = await conversation.agent(context);
  if (agent.model?.provider !== model.provider || agent.model.modelId !== model.modelId || agent.maxTurns !== turns) {
    await conversation.configure({ model, maxTurns: turns }, context);
  }
}

export function chatInterrupted(live: LiveState | undefined) {
  const reason = live?.runFailure?.reason;
  return reason === "interrupted" || reason === "restart_limit";
}

async function interruptedInput(tx: Tx, live: LiveState | undefined) {
  if (live?.run || !chatInterrupted(live)) return;
  const inputs = live?.runFailure?.inputs;
  const id = inputs?.at(0);
  if (id === undefined || inputs?.length !== 1) return;
  const submission = await tx.submission(id);
  if (submission?.type === "input" && submission.status === "unanswered" && submission.entry !== undefined) {
    return submission.id;
  }
}

function openThread(harness: Harness, conversation: Conversation, model: ModelRef, reasoning: boolean,
  followUps: ReturnType<typeof briefingFollowUps>, web: RoutineWeb, skills: ReturnType<typeof skillRunner>,
  skillInvoking: ReturnType<typeof invoking>, sources: ReturnType<typeof chatSources>,
  controls: ReturnType<typeof chatControls>, chatContent: ChatContent, images: boolean, memory: ReturnType<typeof chatMemory>,
  drafting?: ReturnType<typeof routineDrafting>, watching?: ReturnType<typeof watchDrafting>) {
  const readScope = () => harness.snapshot(ChatScope, conversation.id, context);
  async function describeThread() {
    const [summary, scope] = await Promise.all([describe(conversation), readScope()]);
    return { ...summary, ...scope };
  }
  async function readRoutineDraft(entryId: number) {
    const entry = await conversation.commit((tx) => tx.entry(entryId as EntryId), context);
    const result = entry?.conversationId === conversation.id && routineDraftResult(entry);
    if (!result || !("draft" in result) || !result.draft) return;
    const edit = await harness.snapshot(RoutineDraftEdit, conversation.id, String(entryId), context);
    return { draft: edit?.draft ?? result.draft, revision: edit?.revision ?? 0 };
  }

  async function readWatchDraft(entryId: number) {
    const entry = await conversation.commit((tx) => tx.entry(entryId as EntryId), context);
    const draft = entry?.conversationId === conversation.id && watchDraftResult(entry);
    if (!draft) return;
    const edit = await harness.snapshot(WatchDraftEdit, conversation.id, String(entryId), context);
    return { configuration: edit?.configuration ?? draft, revision: edit?.revision ?? 0 };
  }

  async function editWatchDraft(entryId: number, configuration: WatchConfiguration, expected: number) {
    return conversation.commit(async (tx) => {
      const entry = await tx.entry(entryId as EntryId);
      const draft = entry?.conversationId === conversation.id && watchDraftResult(entry);
      if (!draft) return;
      const edit = await tx.doc(WatchDraftEdit, conversation.id, String(entryId), null);
      if (edit.revision !== expected) throw new WatchConflict("This watch draft changed. Review the latest revision.");
      edit.configuration = configuration;
      edit.revision += 1;
      return { configuration, revision: edit.revision };
    }, context);
  }

  function checkDraftRevision(current: number, expected: number) {
    if (current !== expected) throw new RoutineConflict("This draft changed. Reload the preview to edit the latest version.");
  }


  async function prepare(conversation: Conversation, isChat: boolean, briefing?: BriefingReference) {
    const turns = isChat ? chatTurns : maxTurns;
    await configureModel(conversation, model, turns);
    const agent = await conversation.agent(context);
    const scope = await harness.snapshot(ChatScope, conversation.id, context);
    if (scope?.mode) {
      const temporary = scope.mode === "temporary";
      const extensions = temporary ? [controls.extension, memory] : [controls.extension, chatCompactionRecovery, memory, chatContent.extension];
      if (extensions.length !== agent.extensions.length || extensions.some((extension, i) => extension !== agent.extensions[i])) {
        await conversation.configure({
          extensions,
          ...(temporary && { compaction: { enabled: false } }),
          modelTools: temporary ? [] : memory.tools,
        }, context);
      }
      return;
    }
    const extensions = new Map(agent.extensions.map((extension) => [extension.name, extension]));
    extensions.delete(ownerProfileExtension.name);
    const enableFollowUps = Boolean(briefing) && !extensions.has(followUps.name);
    if (enableFollowUps) extensions.set(followUps.name, followUps);
    if (isChat) {
      extensions.set(chatCompactionRecovery.name, chatCompactionRecovery);
      extensions.set(controls.extension.name, controls.extension);
      if (drafting) extensions.set(drafting.name, drafting);
      if (watching) extensions.set(watching.name, watching);
      extensions.set(skillInvoking.name, skillInvoking);
      extensions.set(skillDrafting.name, skillDrafting);
      extensions.set(sources.name, sources);
      extensions.set(memory.name, memory);
      extensions.set(chatContent.extension.name, chatContent.extension);
    }
    const add = [ownerProfileExtension, ...extensions.values()];
    if (add.length !== agent.extensions.length || add.some((extension, i) => extension !== agent.extensions[i])) {
      await conversation.configure({
        extensions: { add },
        ...(enableFollowUps && { compaction: { enabled: false } }),
      }, context);
    }
  }

  return {
    conversationId: conversation.id,
    ...skillDrafts(conversation),
    describe: describeThread,
    readWatchDraft,
    editWatchDraft,
    readControls: () => controls.read(conversation.id),
    watchControls: (signal: AbortSignal) => controls.watch(conversation.id, signal),
    async updateControls(control: ChatControl) {
      if (control.action === "queue" || control.action === "resume") await prepare(conversation, true);
      return controls.update(conversation, control);
    },
    async revise(revision: ChatRevision) {
      if ((await readScope())?.mode === "temporary") return;
      return reviseChat(harness, conversation, revision, (branch) => prepare(branch, true), reasoning);
    },
    async memorySource(entryId: number) {
      const scope = await readScope();
      if (scope?.mode === "temporary" || (await describe(conversation)).kind) return;
      const selected = entryId as EntryId;
      const { items } = await conversation.entries({ minEntryId: selected, maxEntryId: selected }, 1, undefined, context);
      const entry = items[0];
      if (!entry || !UserEntry.is(entry) && entry.kind !== "pi.assistant") return;
      const message = entry.model?.find((item) => item.role === "user" ||
        item.role === "assistant" && item.content.some((part) => part.type === "text" && part.text.trim()));
      if (message) return { source: { conversationId: conversation.id, entryId, timestamp: message.timestamp }, projectId: scope?.projectId };
    },
    async memoryContext(entryId: number) {
      const { items } = await conversation.entries({ order: "descending", maxEntryId: entryId as EntryId }, 40, undefined, context);
      if (items[0]?.id !== entryId || items[0].kind !== "pi.assistant" && !UserEntry.is(items[0])) return;
      const user = items.find(UserEntry.is);
      return user ? chatContent.memoryContext(conversation.id, user.id) : { memories: [] };
    },
    async ownsVisibleMessage(entryId: number) {
      const { items } = await conversation.entries({ minEntryId: entryId as EntryId, maxEntryId: entryId as EntryId },
        1, undefined, context);
      const entry = items[0];
      return Boolean(entry && (entry.kind === "pi.user" || entry.kind === "pi.assistant") &&
        entry.model?.some((message) => message.role === "user" ||
          (message.role === "assistant" && message.content.some((item) => item.type === "text" && item.text.trim()))));
    },
    retryableSubmission(live: LiveState | undefined) {
      return conversation.commit((tx) => interruptedInput(tx, live), context);
    },
    async retry(submissionId: number) {
      if ((await describe(conversation)).kind) return;
      await prepare(conversation, true);
      return conversation.commit(async (tx) => {
        const requestId = `66.chat-retry:${submissionId}`;
        const live = await tx.doc(LiveDoc, conversation.id);
        if (await interruptedInput(tx, live) !== submissionId) return;
        return conversation.admit(tx, { type: "continue", requestId });
      }, context);
    },
    async stop(submissionId: number) {
      if ((await describe(conversation)).kind === "skill") return false;
      return controls.stop(conversation, submissionId);
    },
    async messages(before?: number) {
      const page = await conversation.entries({ order: "descending",
        ...(before && { maxEntryId: (before - 1) as EntryId }) }, 60, undefined, context);
      return { entries: page.items.toReversed(), before: page.next ? page.items.at(-1)?.id : undefined };
    },
    async messageWindow(entryId: number) {
      const limit = 30;
      const selected = entryId as EntryId;
      const [older, newer] = await Promise.all([
        conversation.entries({ order: "descending", maxEntryId: selected }, limit, undefined, context),
        conversation.entries({ order: "ascending", minEntryId: selected }, limit + 1, undefined, context),
      ]);
      if (older.items[0]?.id !== selected) return;
      return { entries: [...older.items.toReversed(), ...newer.items.slice(1)],
        before: older.next ? older.items.at(-1)?.id : undefined, later: newer.next !== undefined };
    },
    async *history(order: "ascending" | "descending", before?: number) {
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
    },
    async priorContinuation(before?: EntryId) {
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
    },
    async interruptedPartials(entries: readonly EntryRecord[]) {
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
    },
    async submit(content: string, requestId: string, briefing?: BriefingReference, options?: Pick<Turn, "image" | "effort" | "parts">) {
      const { kind, mode } = await describeThread();
      if (mode === "temporary" && (options?.parts || options?.image || briefing)) {
        throw new ChatContentError(422, "Temporary chats accept text messages only.");
      }
      if (kind === "skill") return skills.followUp(conversation, content, requestId);
      const isChat = !briefing && kind !== "briefing";
      await prepare(conversation, isChat, briefing);
      const id = await conversation.commit(async (tx) => {
        const existing = await tx.submissionByRequest(conversation.id, requestId);
        if (existing) return existing.id;
        if (isChat) {
          await configure(tx, conversation.id, { thinkingLevel: reasoning ? chatEffort(content, options) : null });
        }
        return conversation.admit(tx, {
          type: "input", requestId, whenBusy: "reject",
          content: options?.parts ? chatContent.turnContent(content, options.parts, images)
            : options?.image ? [{ type: "text", text: content }, { type: "image", ...options.image }] : content,
          entry: briefing && { kind: BriefingQuestion.kind, data: { text: content, briefing } },
        });
      }, context);
      const submission = await harness.submission(id, context);
      if (!submission) throw new Error("Missing chat submission");
      return submission;
    },
    readRoutineDraft,
    async editRoutineDraft(entryId: number, draft: RoutineDraft, revision: number) {
      const current = await readRoutineDraft(entryId);
      if (!current) return;
      checkDraftRevision(current.revision, revision);
      const verified = await verifyDraftSources(draft, web, current.draft);
      return conversation.commit(async (tx) => {
        const edit = await tx.doc(RoutineDraftEdit, conversation.id, String(entryId), null);
        checkDraftRevision(edit.revision, revision);
        edit.draft = verified;
        edit.revision += 1;
        return { draft: verified, revision: edit.revision };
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
            const safe = entry.kind === "pi.assistant" ? {
              ...entry,
              model: entry.model?.map((message) => message.role !== "assistant" ? message : {
                ...message, content: message.content.filter((part) => part.type !== "thinking"),
              }),
            } : entry;
            yield separator + JSON.stringify(safe);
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
  onRoutineWake: (wake: RoutineWake) => void = () => {}, routineTimeZone?: () => string, web = openRoutineWeb(),
  skillWeb: SkillWeb = { search: web.search }, summaryProfile: SummaryProfilePolicy = { use: "form", scope: "all" },
  readChatSource?: ReadChatSource, enableWatches = false, onWatchWake: (wake: RoutineWake) => void = () => {}) {
  const lock = new DatabaseSync(`${path}.writer.sqlite`);
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    throw error;
  }

  let chatContent: ChatContent | undefined;
  let harness: Harness;
  try {
    const content = chatContent = openChatContent(`${path}.host.sqlite`, () => harness);
    const storage = await openNodeSqliteStorage(path);
    const registry = createRegistry();
    const followUps = briefingFollowUps(readBriefing);
    registry.install(followUps);
    registry.install(briefingSummaryUsage);
    registry.install(ownerProfileExtension);
    registry.install(chatCompactionRecovery);
    const drafting = routineTimeZone && routineDrafting(routineTimeZone, web);
    if (drafting) registry.install(drafting);
    const routineWake = createRoutineWakeExtension(onRoutineWake);
    registry.install(routineWake.extension);
    const watchWake = createRoutineWakeExtension(onWatchWake, "watch");
    registry.install(watchWake.extension);
    const watching = enableWatches ? watchDrafting(routineTimeZone) : undefined;
    if (watching) registry.install(watching);
    const reasoning = models.getModel(model.provider, model.modelId)?.reasoning ?? false;
    const controls = chatControls(() => harness, reasoning);
    registry.install(controls.extension);
    const summaryExtension = briefingSummaryProfile(summaryProfile.use, (id, scoped) => harness.commit(async (tx) => {
      (await tx.doc(SummaryProfileLeak, id)).detected = true;
    }, scoped));
    registry.install(summaryExtension);
    const skills = skillRunner(skillWeb, model, () => harness, (tx, id, title) =>
      tx.appendEntry(ConversationTitle, id, { data: { title, kind: "skill" } }), routineTimeZone);
    const skillInvoking = invoking(skills.unavailable, skills.reportContext);
    const sources = chatSources(skillWeb, readChatSource, routineTimeZone);
    registry.install(sources);
    const memory = chatMemory(content);
    registry.install(memory);
    registry.install(content.extension);
    registry.install(skills.extension);
    registry.install(skillInvoking);
    registry.install(skillDrafting);
    harness = await Harness.open(storage, {
      models,
      registry,
      onReport(report) {
        console.warn(`Pi harness report ${JSON.stringify({
          kind: report.kind,
          reason: "reason" in report ? report.reason : undefined,
          taskKind: "task" in report ? report.task?.kind : undefined,
          extension: "extension" in report ? report.extension : undefined,
        })}`);
      },
      settings: {
        extensions: [],
        steeringMode: "all",
        afterFailedRun: "withdraw",
        stream: { timeoutMs: requestTimeoutMs, maxRetries: 0, cacheRetention: "none" },
        retry: { enabled: false, maxRetries: 0 },
        compaction: { reserveTokens: 4_096, keepRecentTokens: 8_192, backgroundTokens: 0 },
      },
    }, context);

    try {
      const root = await harness.root(context, { agent: { model, maxTurns: chatTurns } });
      await configureModel(root, model, chatTurns);
      await seedSkills(harness);
      let recoveryCursor: Cursor | undefined;
      do {
        const page = await harness.commit((tx) => tx.scanConversations({ order: "ascending" }, 100, recoveryCursor), context);
        for (const record of page.items) {
          if (!record.owner) await controls.pauseRecovered(record.id);
        }
        recoveryCursor = page.next;
      } while (recoveryCursor);

      async function allocateThread(key: string, purpose?: "briefing" | "summary", routine?: { id: string; name: string },
        scope?: ConversationScope) {
        return harness.commit(async (tx) => {
          const receipt = await tx.doc(ConversationRequest, key, null);
          if (receipt.conversationId !== null) {
            if (!purpose) {
              const prior = await tx.doc(ChatScope, receipt.conversationId as ConversationId);
              if (prior.mode !== scope?.mode || prior.projectId !== scope?.projectId) {
                throw new ChatContentError(409, "This request ID already created a conversation in another scope.");
              }
            }
            return receipt.conversationId;
          }
          if (scope?.mode === "project" && !(await tx.doc(ChatProjects)).projects.some(({ id }) => id === scope.projectId)) {
            throw new ChatContentError(404, "Project not found.");
          }
          const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
          await configure(tx, conversation.id, { model, maxTurns });
          if (scope?.mode) {
            const stored = await tx.doc(ChatScope, conversation.id);
            stored.mode = scope.mode;
            if (scope.projectId) stored.projectId = scope.projectId;
            // Older servers use this marker to omit the chat from listings and retrieval.
            await tx.doc(InternalBriefing, conversation.id);
          }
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

      const summarizeBriefing: SummarizeBriefing = async (run, signal, priorDigests) => {
        const scoped = withAbortSignal(signal, context);
        const content = JSON.stringify({ ...briefingSnapshot(run), ...(priorDigests?.length && { priorDigests }) });

        async function generate(requestId: string, allowProfile: boolean) {
          const id = await allocateThread(requestId, "summary");
          const conversation = await harness.conversation(id as ConversationId, scoped);
          if (!conversation) throw new Error("Briefing summary conversation is unavailable");
          await configureModel(conversation, model);
          const extensions = allowProfile ? [briefingSummaryUsage, summaryExtension] : [briefingSummaryUsage];
          const agent = await conversation.agent(scoped);
          if (extensions.length !== agent.extensions.length || extensions.some(({ name }, index) => name !== agent.extensions[index]?.name)) {
            await conversation.configure({ extensions }, scoped);
          }
          const submission = await conversation.submit({ type: "input", content, requestId, whenBusy: "reject" }, scoped);
          const result = await submission.wait(scoped);
          if (result.status !== "done" || !result.answer) throw new Error("Briefing summary did not finish");
          const entry = await harness.commit((tx) => tx.entry(result.answer), scoped);
          const answer = entry?.conversationId === id && entry.model?.find((message) => message.role === "assistant");
          if (!answer || answer.stopReason !== "stop") throw new Error("Briefing summary was incomplete");
          const text = answer.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("").trim();
          if (!text) throw new Error("Briefing summary was empty");
          return { text, leaked: allowProfile && (await harness.snapshot(SummaryProfileLeak, conversation.id, scoped))?.detected };
        }

        const allowProfile = summaryProfile.scope === "all" || (run.routineName === undefined && !run.instructions);
        const first = await generate(`briefing-summary:${run.requestId}`, allowProfile);
        if (!first.leaked) return first.text;
        // A separate submission keeps the rejected answer out of the regeneration prompt and survives a restart.
        return (await generate(`briefing-summary-unprofiled:${run.requestId}`, false)).text;
      };

      const images = models.getModel(model.provider, model.modelId)?.input.includes("image") ?? false;
      return {
        chatContent: content,
        ...openThread(harness, root, model, reasoning, followUps, web, skills, skillInvoking, sources, controls, content, images, memory, drafting, watching),
        skills,
        ...memoryStore(harness, content),
        capabilities: {
          images,
          files: true,
          artifacts: true,
          reasoning,
          web: !!skillWeb.search,
          conversationControls: true as const,
          privateContext: true as const,
        },
        resume: () => harness.resume(),
        armRoutineWake: (wake: RoutineWake | null) => routineWake.arm(harness, root, wake),
        armWatchWake: (wake: RoutineWake | null) => watchWake.arm(harness, root, wake),
        async publishWatchAlert(conversationId: number, alert: WatchAlert) {
          const target = await harness.conversation(conversationId as ConversationId, context);
          if (!target || (await harness.snapshot(ChatScope, target.id, context))?.mode === "temporary") {
            throw new WatchConflict("The watch destination is unavailable.");
          }
          await target.commit(async (tx) => {
            const receipt = await tx.doc(WatchDeliveryReceipt, target.id, alert.id, null);
            if (receipt.delivered) return;
            await tx.appendEntry(WatchAlertEntry, target.id, { data: alert });
            receipt.delivered = true;
          }, context);
        },
        closed: harness.closed,
        async getThread(id: number) {
          const record = await harness.commit((tx) => tx.conversation(id as ConversationId), context);
          if (!record || record.owner || record.parent && !(await harness.snapshot(ChatBranch, record.id, context))?.source
              || !(await harness.snapshot(ChatScope, record.id, context))?.mode &&
                await harness.snapshot(InternalBriefing, record.id, context)) return undefined;
          const conversation = await harness.conversation(record.id, context);
          return conversation && openThread(harness, conversation, model, reasoning, followUps, web, skills, skillInvoking, sources, controls, content, images, memory, drafting, watching);
        },
        async listThreads(): Promise<ConversationList> {
          const conversations: ConversationSummary[] = [];
          let cursor: Cursor | undefined;
          do {
            const page = await harness.commit((tx) => tx.scanConversations({ order: "descending" }, 100, cursor), context);
            for (const record of page.items) {
              const scope = await harness.snapshot(ChatScope, record.id, context);
              if (record.owner || record.parent && !(await harness.snapshot(ChatBranch, record.id, context))?.source
                  || !scope?.mode && await harness.snapshot(InternalBriefing, record.id, context)) continue;
              const conversation = await harness.conversation(record.id, context);
              if (conversation) conversations.push({ ...await describe(conversation), ...scope });
            }
            cursor = page.next;
          } while (cursor);
          return { rootId: root.id, conversations };
        },
        createThread(requestId: string, scope?: ConversationScope) {
          return allocateThread(`chat:${requestId}`, undefined, undefined, scope);
        },
        async readOwnerProfile() {
          return await harness.snapshot(OwnerProfileDoc, context) ?? { profile: "" };
        },
        saveOwnerProfile(profile: string) {
          return harness.commit(async (tx) => {
            const doc = await tx.doc(OwnerProfileDoc);
            doc.profile = profile;
            return { profile };
          }, context);
        },
        summarizeBriefing,
        routineThread(routine: { id: string; name: string }) {
          if (routine.id === morningBriefingId) return allocateThread("briefing", "briefing");
          return allocateThread(`briefing:${routine.id}`, "briefing", routine);
        },
        async close() {
          try {
            await harness.close(context);
          } finally {
            try { content.close(); } finally { lock.close(); }
          }
        },
      };
    } catch (error) {
      await harness.close(context).catch(() => {});
      throw error;
    }
  } catch (error) {
    try { chatContent?.close(); } finally { lock.close(); }
    throw error;
  }
}

export type PiSession = Awaited<ReturnType<typeof openPiSession>>;
export type PiThread = ReturnType<typeof openThread>;
