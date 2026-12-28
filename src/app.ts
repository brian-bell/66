import { ChatContentError, displayUserContent } from "./chat-content.ts";
import { partsSchema, registerChatContentRoutes } from "./chat-content-routes.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { Readable } from "node:stream";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationBusy, type ConversationView, type LiveState } from "@earendil-works/pi-durable";
import Fastify, { LogController, type FastifyError, type FastifyInstance, type FastifyRequest } from "fastify";
import {
  maxMessageLength, parseConversationId, requestIdPattern, type CreateConversation, type Progress, type Transcript,
  type ChatControl, type ChatRevision, type ConversationScope, type RetryTurn, type Turn, type TurnAccepted,
} from "../shared/contracts/chat.ts";
import { ChatControlConflict } from "./chat-controls.ts";
import { ChatContinuation, continuationSuffix, type ChatContinuationData } from "./chat-revisions.ts";
import { maxOwnerProfileLength, ownerProfileLength, ownerProfileLengthError, type OwnerProfile } from "../shared/contracts/owner-profile.ts";
import { chatInterrupted, type PiSession, type PiThread } from "./pi-session.ts";
import { BriefingQuestion } from "./briefing-context.ts";
import { chatCompactionFailed } from "./chat-compaction.ts";
import { conversationScope, registerChatContextRoutes, scopeProperties } from "./chat-context-routes.ts";
import {
  gmailMessageIdPattern, maxCalendarIdLength, maxCalendars, maxGitHubTeams, maxGmailQueryLength,
  type CalendarPreferences, type GitHubPreferences,
} from "../shared/contracts/briefing.ts";
import { validCalendarPreferences, type Briefings } from "./briefings.ts";
import { validGitHubPreferences } from "./github-briefing.ts";
import { GoogleConnectionRequired } from "./google.ts";
import { morningBriefingId } from "../shared/contracts/routine.ts";
import { routineDraftResult } from "./routine-draft.ts";
import { registerRoutineDraftRoutes } from "./routine-draft-routes.ts";
import { registerRoutineRoutes } from "./routine-routes.ts";
import { registerWatchRoutes } from "./watch-routes.ts";
import { WatchAlertEntry, watchDraftResult } from "./watch-draft.ts";
import type { Watches } from "./watches.ts";
import { literalMarkdown } from "./skills/research.ts";
import { routineSourceUrl } from "../shared/contracts/routine-web.ts";
import { registerWeb } from "./web.ts";
import { skillDraftResult } from "./skills/drafting.ts";
import { skillOffer } from "./skills/invoking.ts";
import { researchContinuationText } from "./skills/research.ts";
import { SkillAnswer, SkillConflict } from "./skills/runner.ts";
import { registerSkillRoutes } from "./skills/routes.ts";
import { usageRange, type ModelUsageStore } from "./model-usage.ts";

export const host = "127.0.0.1";

type ChatOptions = { session: PiSession; ownerToken: string; developmentOrigin?: string; briefings?: Briefings; watches?: Watches;
  modelUsage?: ModelUsageStore; closeUsage?: () => Promise<void>; usageClock?: () => number };
type ThreadParams = { threadId: string };
export type ResolveThread = (request: FastifyRequest<{ Params: ThreadParams }>) =>
  PiThread | undefined | Promise<PiThread | undefined>;

function jsonRequest(request: FastifyRequest) {
  return request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function transcript(view: Pick<ConversationView, "entries" | "before">, isSkill: boolean,
  continuation?: ChatContinuationData, interrupted?: Set<number>): Transcript {
  const messages = view.entries.flatMap((entry): Transcript["messages"] => {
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
  return { messages, earlier: view.before !== undefined };
}

async function visibleTranscript(thread: PiThread, view: Pick<ConversationView, "entries" | "before">, isSkill: boolean) {
  const [preceding, interrupted] = await Promise.all([
    thread.priorContinuation(view.entries[0]?.id), thread.interruptedPartials(view.entries),
  ]);
  return transcript(view, isSkill, preceding, interrupted);
}

function progress(view: ConversationView, isChat: boolean): Progress {
  const live = view.docs["pi.live"] as LiveState | undefined;
  const partial = live?.generation?.message?.content
    .map((block) => block.type === "text" ? block.text : "").join("") ?? "";
  const failure = live?.runFailure?.reason;
  const marker = live?.run?.first === undefined ? undefined : view.entries.find((entry) => entry.id === live.run?.first);
  const status = live?.run ? "running"
    : chatInterrupted(live) ? "interrupted"
    : failure && failure !== "aborted" ? "failed" : "idle";
  const effort = isChat && live?.run ? view.docs["pi.agent"]?.thinkingLevel : undefined;
  const tool = live?.tools?.find((item) => item.status === "running");
  const source = tool?.details;
  const personal = source === "calendar" ? "Checking your calendar" : source === "gmail" ? "Reading Gmail"
    : source === "github" ? "Checking GitHub reviews" : source === "github_checks" ? "Checking pull request status" : source === "briefing" ? "Reading your briefing"
    : source === "briefing_changes" ? "Comparing saved and live sources" : "Checking connected sources";
  const labels: Record<string, string> = {
    read_personal_source: personal, lookup_web: "Reading public sources",
    read_research_report: "Reading a saved report",
    search_previous_chats: "Searching earlier chats", search_routine_web: "Finding routine sources",
    run_skill: "Preparing a research brief", draft_briefing_routine: "Drafting a routine", draft_watch: "Drafting a watch",
  };
  const activity = live?.compactions?.some((item) => item.blocking) ? "Summarizing earlier messages"
    : live?.generation?.retry ? "Retrying connection"
    : tool ? labels[tool.name] ?? "Using a tool" : undefined;
  return {
    status,
    ...(live?.run?.inputs[0] && { activeSubmissionId: live.run.inputs[0] }),
    ...(activity && { activity }),
    ...((effort === "low" || effort === "medium" || effort === "high") && { effort }),
    ...(failure === "aborted" && !live?.run && { stopped: true }),
    partial: status !== "running" ? "" : ChatContinuation.is(marker) ? continuationSuffix(marker.data.prefix, partial, true) : partial,
    ...(isChat && status === "failed" && chatCompactionFailed(live) && { historySummaryFailed: true }),
  };
}

function registerChat(app: FastifyInstance, { session, ownerToken, developmentOrigin, briefings, watches, modelUsage, closeUsage,
  usageClock = Date.now }: ChatOptions,
  localOrigin: string, httpsOrigin?: URL) {
  const expected = digest(ownerToken);
  const activeStreams = new Set<() => void>();
  app.addHook("preClose", async () => {
    for (const close of activeStreams) close();
  });
  app.addHook("onClose", async () => {
    try {
      try { await watches?.close(); } finally { await briefings?.close(); }
    } finally {
      try { await session.close(); } finally { await closeUsage?.(); }
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!request.routeOptions.url?.startsWith("/api/")) return;
    const header = request.headers.origin;
    const isProxied = httpsOrigin !== undefined && request.headers.host === httpsOrigin.host;
    const origin = isProxied ? httpsOrigin.origin : localOrigin;
    if ((header !== undefined || ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) && header !== origin
      && (isProxied || developmentOrigin === undefined || header !== developmentOrigin)) {
      return reply.code(403).send({ error: "Unexpected request origin" });
    }
    const match = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(request.headers.authorization ?? "");
    if (!match?.[1] || !timingSafeEqual(expected, digest(match[1]))) {
      return reply.header("WWW-Authenticate", 'Bearer realm="66"').code(401).send({ error: "An API key is required" });
    }
  });

  app.head("/api/chat", async (_, reply) => reply.code(204).send());
  registerWeb(app, briefings && briefings.google.callback);

  const findThread: ResolveThread = ({ params }) => {
    const id = parseConversationId(params.threadId);
    return id === undefined ? undefined : session.getThread(id);
  };

  app.get("/api/chat/capabilities", () => ({ ...session.capabilities, ...(watches && { watches: true }) }));
  if (watches) registerWatchRoutes(app, watches, session, findThread);
  registerChatContextRoutes(app, session, jsonRequest);

  app.get("/api/settings/profile", () => session.readOwnerProfile());
  app.post<{ Body: OwnerProfile }>("/api/settings/profile", {
    bodyLimit: 64 * 1024,
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["profile"],
        properties: { profile: { type: "string" } },
      },
    },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const { profile } = request.body;
    if (ownerProfileLength(profile) > maxOwnerProfileLength) {
      return reply.code(400).send({ error: ownerProfileLengthError });
    }
    return session.saveOwnerProfile(profile);
  });

  app.get("/api/conversations", () => session.listThreads());
  app.post<{ Body: CreateConversation }>("/api/conversations", {
    bodyLimit: 1024,
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["requestId"],
        properties: { requestId: { type: "string", pattern: requestIdPattern }, ...scopeProperties },
      },
    },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const id = await session.createThread(request.body.requestId, conversationScope(request.body));
    return reply.code(201).header("Location", `/api/conversations/${id}`).send({ id });
  });
  app.get<{ Params: ThreadParams }>("/api/conversations/:threadId", async (request, reply) => {
    const thread = await findThread(request);
    return thread ? thread.describe() : reply.callNotFound();
  });

  registerThreadRoutes(app, "/api/chat", "/api/chat", () => session, activeStreams, session.capabilities);
  registerThreadRoutes(app, "/api/conversations/:threadId", "/api/conversations/:threadId/turns", findThread, activeStreams, session.capabilities, briefings);
  registerSkillRoutes(app, session.skills, findThread);
  registerChatContentRoutes(app, session.chatContent, findThread, session.capabilities.images, session.deleteChatFile);
  app.post<{ Body: Turn & ConversationScope }>("/api/conversations/first-turn", firstTurnSchema, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    if (request.body.briefingRequestId) return reply.code(422).send({ error: "Open the saved briefing to ask a follow-up." });
    const scope = conversationScope(request.body);
    if (scope?.mode === "temporary" && (request.body.parts || request.body.image)) {
      return reply.code(422).send({ error: "Temporary chats accept text messages only." });
    }
    const id = await session.createThread(request.body.requestId, scope);
    const thread = await session.getThread(id);
    if (!thread) return reply.callNotFound();
    const accepted = await acceptTurn(request.body, thread, session.capabilities);
    return reply.code(202).send({ ...accepted, conversationId: id });
  });
  if (briefings) registerBriefings(app, briefings, findThread);
  app.get<{ Querystring: { period?: string; from?: string; to?: string } }>("/api/model-usage", {
    schema: { querystring: { type: "object", additionalProperties: false, properties: {
      period: { type: "string" }, from: { type: "string", maxLength: 64 }, to: { type: "string", maxLength: 64 },
    } } },
  }, (request, reply) => {
    if (!modelUsage) return reply.code(503).send({ error: "Model usage unavailable" });
    const timeZone = briefings?.settings().timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const range = usageRange(request.query, usageClock(), timeZone);
    if (!range) return reply.code(400).send({ error: "Choose a period or send an increasing range of ISO timestamps with offsets" });
    return reply.header("Cache-Control", "no-store").send(modelUsage.rollup(range, timeZone));
  });
}

function registerBriefings(app: FastifyInstance, briefings: Briefings, findThread: ResolveThread) {
  registerRoutineRoutes(app, briefings);
  registerRoutineDraftRoutes(app, briefings, findThread);
  app.get("/api/activity", () => briefings.activity());
  app.get("/api/settings/calendar", () => briefings.settings());
  app.post<{ Body: CalendarPreferences }>("/api/settings/calendar", {
    bodyLimit: 8192,
    schema: { body: {
      type: "object", required: ["calendarIds", "timeZone"], additionalProperties: false,
      properties: {
        calendarIds: { type: "array", minItems: 1, maxItems: maxCalendars, uniqueItems: true,
          items: { type: "string", maxLength: maxCalendarIdLength } },
        timeZone: { type: "string", maxLength: 100 },
      },
    } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    if (!validCalendarPreferences(request.body)) return reply.code(400).send({ error: "Invalid calendar IDs or time zone" });
    return briefings.saveSettings(request.body);
  });
  app.get("/api/settings/gmail", () => briefings.gmailSettings());
  app.post<{ Body: { query: string } }>("/api/settings/gmail", {
    bodyLimit: 4096,
    schema: { body: {
      type: "object", required: ["query"], additionalProperties: false,
      properties: { query: { type: "string", minLength: 1, maxLength: maxGmailQueryLength, pattern: "\\S" } },
    } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    return briefings.saveGmailSettings(request.body.query.trim());
  });
  app.get("/api/settings/github", () => briefings.githubSettings());
  app.post<{ Body: GitHubPreferences }>("/api/settings/github", {
    bodyLimit: 8192,
    schema: { body: {
      type: "object", required: ["login", "teams"], additionalProperties: false,
      properties: {
        login: { type: "string", maxLength: 39 },
        teams: { type: "array", maxItems: maxGitHubTeams, items: { type: "string", maxLength: 140 } },
      },
    } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    if (!validGitHubPreferences(request.body)) return reply.code(400).send({ error: "Invalid GitHub login or teams" });
    return briefings.saveGitHubSettings(request.body);
  });
  for (const [url, connection] of [
    ["/api/connections/google", briefings.google.calendar],
    ["/api/connections/gmail", briefings.google.gmail],
  ] as const) {
    app.post(url, async (request, reply) => {
      if (connection.status() === "unconfigured") return reply.code(409).send({ error: "Google OAuth credentials are missing" });
      return { url: connection.connect(request.headers.origin!) };
    });
  }
  app.post<{ Body: CreateConversation & { routineId?: string } }>("/api/briefings", {
    bodyLimit: 1024,
    schema: { body: {
      type: "object", required: ["requestId"], additionalProperties: false,
      properties: { requestId: { type: "string", pattern: requestIdPattern }, routineId: { type: "string", maxLength: 36 } },
    } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const { requestId, routineId = morningBriefingId } = request.body;
    const handle = briefings.routines.forId(routineId);
    if (!handle) return reply.callNotFound();
    const conversationId = await briefings.ensureRoutineThread(routineId);
    const custom = routineId !== morningBriefingId ? handle.configuration() : undefined;
    const run = briefings.start(requestId, conversationId, undefined, custom);
    if (run.conversationId !== conversationId) return reply.code(409).send({ error: "Request ID belongs to another routine." });
    return reply.code(202).send(run);
  });
  app.get<{ Params: ThreadParams }>("/api/conversations/:threadId/briefings", async (request, reply) => {
    const thread = await findThread(request);
    return thread ? briefings.list(thread.conversationId) : reply.callNotFound();
  });
  app.get<{ Params: ThreadParams & { requestId: string } }>("/api/conversations/:threadId/briefings/:requestId", {
    schema: { params: { type: "object", properties: { requestId: { type: "string", pattern: requestIdPattern } } } },
  }, async (request, reply) => {
    const thread = await findThread(request);
    const run = thread && briefings.getRun(thread.conversationId, request.params.requestId);
    return run ?? reply.callNotFound();
  });
  app.post<{ Params: { requestId: string }; Body: { messageId: string } }>("/api/briefings/:requestId/gmail/reply", {
    bodyLimit: 1024,
    schema: {
      params: { type: "object", properties: { requestId: { type: "string", pattern: requestIdPattern } } },
      body: {
        type: "object", required: ["messageId"], additionalProperties: false,
        properties: { messageId: { type: "string", pattern: gmailMessageIdPattern } },
      },
    },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    try {
      const suggestion = await briefings.suggestReply(request.params.requestId, request.body.messageId);
      return suggestion ?? reply.callNotFound();
    } catch (error) {
      if (error instanceof GoogleConnectionRequired) {
        return reply.code(409).send({ error: "Connect Gmail and run a fresh briefing" });
      }
      return reply.code(502).send({ error: "Could not generate a reply suggestion" });
    }
  });
}

const turnSchema = {
    bodyLimit: 4 * 1024 * 1024 + 64 * 1024,
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["text", "requestId"],
        properties: {
          text: { type: "string", minLength: 1, maxLength: maxMessageLength, pattern: "\\S" },
          requestId: { type: "string", pattern: requestIdPattern },
          effort: { type: "string", enum: ["high"] },
          image: { type: "object", additionalProperties: false, required: ["data", "mimeType"], properties: {
            data: { type: "string", maxLength: 4 * 1024 * 1024 },
            mimeType: { type: "string", enum: ["image/png", "image/jpeg"] },
          } },
          parts: partsSchema,
          briefingRequestId: { type: "string", pattern: requestIdPattern },
        },
      },
    },
};

const firstTurnSchema = {
  ...turnSchema,
  schema: { body: { ...turnSchema.schema.body, properties: { ...turnSchema.schema.body.properties, ...scopeProperties } } },
};

async function acceptTurn(body: Turn, thread: PiThread, capabilities: PiSession["capabilities"], briefings?: Briefings) {
  const { text, requestId, briefingRequestId, image, effort, parts } = body;
  const kind = (await thread.describe()).kind;
  if (((image || effort || parts) && kind) || (image && (!capabilities.images || parts)) || (effort && !capabilities.reasoning)) {
    throw new ChatContentError(422, "This conversation does not support that input.");
  }
  if (image) {
    const bytes = Buffer.from(image.data, "base64");
    const signature = Buffer.from(image.mimeType === "image/png" ? "89504e470d0a1a0a" : "ffd8ff", "hex");
    if (!bytes.subarray(0, signature.length).equals(signature) || bytes.toString("base64") !== image.data) {
      throw new ChatContentError(400, "Invalid PNG or JPEG.");
    }
  }
  const isBriefing = briefings && kind === "briefing";
  const run = isBriefing ? briefings.completedRun(thread.conversationId, briefingRequestId) : undefined;
  if (briefingRequestId && !run) throw new ChatContentError(404, "Briefing not found.");
  if (isBriefing && !run) throw new ChatContentError(422, "Run a briefing before asking about its results");
  try {
    const submission = await thread.submit(text.trim(), requestId, run && {
      requestId: run.requestId, requestedAt: run.requestedAt, timeZone: run.timeZone,
    }, { image, effort, parts });
    const { entry } = await submission.status(BACKGROUND_CONTEXT);
    return { submissionId: submission.id, entryId: entry } satisfies TurnAccepted;
  } catch (error) {
    if (error instanceof SkillConflict) throw new ChatContentError(409, error.message);
    if (error instanceof ConversationBusy) throw new ChatContentError(409, "The previous turn is still running.");
    throw error;
  }
}

function registerThreadRoutes(app: FastifyInstance, path: string, postPath: string,
  resolveThread: ResolveThread, activeStreams: Set<() => void>, capabilities: PiSession["capabilities"], briefings?: Briefings) {
  const requestId = { type: "string", pattern: requestIdPattern };
  const messageText = { type: "string", minLength: 1, maxLength: maxMessageLength, pattern: "\\S" };
  const entryId = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
  const controlSchema = (action: ChatControl["action"], properties: object = {}) => ({
    type: "object", additionalProperties: false, required: ["action", ...Object.keys(properties)],
    properties: { action: { type: "string", const: action }, ...properties },
  });
  app.get<{ Params: ThreadParams; Querystring: { entryId?: string } }>(`${path}/context`, async (request, reply) => {
    const id = parseConversationId(request.query.entryId ?? "");
    if (!id) return reply.code(400).send({ error: "Invalid message ID" });
    const thread = await resolveThread(request);
    return await thread?.memoryContext(id) ?? reply.callNotFound();
  });
  app.post<{ Params: ThreadParams; Body: ChatControl }>(`${path}/controls`, {
    bodyLimit: 64 * 1024,
    schema: { body: { oneOf: [
      controlSchema("steer", { requestId, targetSubmissionId: entryId, text: messageText }),
      controlSchema("queue", { requestId, text: messageText }),
      controlSchema("edit", { requestId, text: messageText }),
      controlSchema("cancel", { requestId }),
      controlSchema("resume"),
    ] } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    if ((await thread.describe()).kind) return reply.code(422).send({ error: "Conversation controls are unavailable here." });
    try {
      const control = request.body;
      return await thread.updateControls("text" in control ? { ...control, text: control.text.trim() } : control);
    } catch (error) {
      if (error instanceof ChatControlConflict) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });
  app.post<{ Params: ThreadParams; Body: ChatRevision }>(`${path}/revisions`, {
    bodyLimit: 64 * 1024,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["action", "requestId", "entryId"],
      properties: { action: { type: "string", enum: ["regenerate", "edit", "branch", "continue"] },
        requestId, entryId, text: messageText },
    } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    const summary = await thread.describe();
    if (summary.kind || summary.mode === "temporary") return reply.code(422).send({ error: "Conversation revisions are unavailable here." });
    const revision = request.body;
    if ((revision.action === "edit") !== Boolean(revision.text)) {
      return reply.code(400).send({ error: "Provide text for an edited message." });
    }
    const window = await thread.messageWindow(revision.entryId);
    if (!window || !transcript(window, false).messages.some(({ id }) => id === revision.entryId)) return reply.callNotFound();
    try {
      const accepted = await thread.revise({ ...revision, text: revision.text?.trim() });
      if (!accepted) return reply.code(409).send({ error: "That message does not support this revision." });
      return reply.code(202).send(accepted);
    } catch (error) {
      if (error instanceof ChatControlConflict) return reply.code(409).send({ error: error.message });
      if (error instanceof ConversationBusy) return reply.code(409).send({ error: "The previous turn is still running." });
      throw error;
    }
  });
  app.get<{ Params: ThreadParams; Querystring: { before?: string; around?: string } }>(`${path}/messages`, async (request, reply) => {
    const before = request.query.before === undefined ? undefined : parseConversationId(request.query.before);
    const around = request.query.around === undefined ? undefined : parseConversationId(request.query.around);
    if (request.query.before !== undefined && !before || request.query.around !== undefined && !around || before && around) {
      return reply.code(400).send({ error: "Invalid message ID" });
    }
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    const skill = (await thread.describe()).kind === "skill";
    if (around) {
      const window = await thread.messageWindow(around);
      if (!window) return reply.callNotFound();
      const result = await visibleTranscript(thread, window, skill);
      return result.messages.some(({ id }) => id === around) ? { ...result, later: window.later } : reply.callNotFound();
    }
    let cursor = before;
    for (;;) {
      if (cursor === 1) return { messages: [], earlier: false };
      const page = await thread.messages(cursor);
      const result = await visibleTranscript(thread, page, skill);
      if (result.messages.length || !page.before) return result;
      cursor = page.before;
    }
  });
  app.get<{ Params: ThreadParams; Querystring: { q: string; before?: string } }>(`${path}/search`, {
    schema: { querystring: { type: "object", additionalProperties: false, required: ["q"],
      properties: { q: { type: "string", minLength: 1, maxLength: 256, pattern: "\\S" }, before: { type: "string" } } } },
  }, async (request, reply) => {
    const before = request.query.before === undefined ? undefined : parseConversationId(request.query.before);
    if (request.query.before !== undefined && !before) return reply.code(400).send({ error: "Invalid message ID" });
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    const skill = (await thread.describe()).kind === "skill";
    const query = request.query.q.trim().normalize("NFKC").toLowerCase();
    const messages: Transcript["messages"] = [];
    for await (const page of thread.history("descending", before)) {
      const entries = page.toReversed();
      const visible = await visibleTranscript(thread, { entries }, skill);
      for (const message of visible.messages.toReversed()) {
        if (!message.text.normalize("NFKC").toLowerCase().includes(query)) continue;
        if (messages.length === 40) return { messages, earlier: true };
        messages.push(message);
      }
    }
    return { messages, earlier: false };
  });
  app.post<{ Params: ThreadParams; Body: RetryTurn }>(`${path}/stop`, {
    bodyLimit: 1024,
    schema: { body: { type: "object", additionalProperties: false, required: ["submissionId"],
      properties: { submissionId: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } } } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    if (!await thread.stop(request.body.submissionId)) return reply.code(409).send({ error: "That reply has ended." });
    return { stopped: true };
  });
  app.post<{ Body: Turn; Params: ThreadParams }>(postPath, turnSchema, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    return reply.code(202).send(await acceptTurn(request.body, thread, capabilities, briefings));
  });

  app.post<{ Body: RetryTurn; Params: ThreadParams }>(`${postPath}/retry`, {
    bodyLimit: 1024,
    schema: { body: {
      type: "object", additionalProperties: false, required: ["submissionId"],
      properties: { submissionId: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
    } },
  }, async (request, reply) => {
    if (!jsonRequest(request)) return reply.code(415).send({ error: "Send an application/json body" });
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    const submissionId = await thread.retry(request.body.submissionId);
    if (submissionId === undefined) return reply.code(409).send({ error: "That turn can no longer be retried." });
    return reply.code(202).send({ submissionId } satisfies TurnAccepted);
  });

  app.get<{ Params: ThreadParams }>(`${path}/export`, { exposeHeadRoute: false }, async (request, reply) => {
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    const skill = (await thread.describe()).kind === "skill";
    async function* visibleExport(thread: PiThread) {
      yield `{"conversationId":${thread.conversationId},"entries":[`;
      let separator = "";
      for await (const entries of thread.history("ascending")) {
        const { messages } = await visibleTranscript(thread, { entries }, skill);
        for (const message of messages) {
          yield separator + JSON.stringify({ kind: `pi.${message.role}`, ...message });
          separator = ",";
        }
      }
      yield "]}\n";
    }
    return reply.type("application/json")
      .header("Content-Disposition", 'attachment; filename="66-chat.json"')
      .send(Readable.from(visibleExport(thread)));
  });

  app.get<{ Params: ThreadParams }>(`${path}/archive`, { exposeHeadRoute: false }, async (request, reply) => {
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    return reply.type("application/json")
      .header("Content-Disposition", 'attachment; filename="66-chat-archive.json"')
      .send(Readable.from(thread.exportJson()));
  });

  app.get<{ Params: ThreadParams }>(`${path}/events`, { exposeHeadRoute: false }, async (request, reply) => {
    const thread = await resolveThread(request);
    if (!thread) return reply.callNotFound();
    const { kind } = await thread.describe();
    const isSkill = kind === "skill";
    const controller = new AbortController();
    const raw = reply.raw;
    const close = () => {
      controller.abort();
      raw.end();
    };
    activeStreams.add(close);
    raw.once("close", () => {
      controller.abort();
      activeStreams.delete(close);
    });

    const watch = await thread.watch(controller.signal);
    const controlsWatch = kind ? undefined : await thread.watchControls(controller.signal);
    if (controller.signal.aborted) {
      await watch.stop();
      if (controlsWatch) await controlsWatch.stop();
      return;
    }
    reply.hijack();
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) raw.setHeader(name, value);
    }
    raw.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    raw.writeHead(200);

    let lastEntries: ConversationView["entries"] | undefined;
    let lastProgress: Progress | undefined;
    const deltas = request.headers["x-66-deltas"] === "1";
    const send = async (view: ConversationView) => {
      let frame = "";
      if (view.entries !== lastEntries) {
        frame += `event: transcript\ndata: ${JSON.stringify(await visibleTranscript(thread, view, isSkill))}\n\n`;
        lastEntries = view.entries;
      }
      const current: Progress = isSkill ? { status: "idle", partial: "" } : progress(view, kind === undefined);
      if (controlsWatch?.value) current.controls = await thread.readControls();
      if (!kind && current.status === "interrupted") {
        current.retrySubmissionId = await thread.retryableSubmission(view.docs["pi.live"] as LiveState | undefined);
      }
      const sameRun = lastProgress && current.status === "running" && lastProgress.status === "running"
        && current.activeSubmissionId === lastProgress.activeSubmissionId && current.activity === lastProgress.activity
        && current.effort === lastProgress.effort && JSON.stringify(current.controls) === JSON.stringify(lastProgress.controls);
      if (!frame && deltas && sameRun && lastProgress && current.partial.startsWith(lastProgress.partial)) {
        const offset = lastProgress.partial.length;
        if (current.partial.length > offset) {
          frame = `event: delta\ndata: ${JSON.stringify({ offset, text: current.partial.slice(offset) })}\n\n`;
        }
      } else if (frame || JSON.stringify(current) !== JSON.stringify(lastProgress)) {
        frame += `event: progress\ndata: ${JSON.stringify(current)}\n\n`;
      }
      lastProgress = current;
      if (frame && !raw.write(frame)) await once(raw, "drain", { signal: controller.signal });
    };

    const heartbeat = setInterval(() => {
      if (!raw.writableNeedDrain) raw.write(": heartbeat\n\n");
    }, 15_000);
    let written = Promise.resolve();
    const sendLatest = () => {
      written = written.then(() => send(watch.value)).catch((error: unknown) => {
        if (!controller.signal.aborted) app.log.error(error);
        close();
      });
      return written;
    };
    try {
      await sendLatest();
      if (!controller.signal.aborted) {
        watch.start(async (call) => { if (call.kind === "value") await sendLatest(); });
        if (controlsWatch) controlsWatch.start(async (call) => { if (call.kind === "value") await sendLatest(); });
      }
      await watch.closed;
    } finally {
      clearInterval(heartbeat);
      await watch.stop();
      if (controlsWatch) await controlsWatch.stop();
      if (!raw.destroyed) close();
    }
  });
}

export function buildApp(port: number, logger = false, chat?: ChatOptions, httpsOrigin?: URL) {
  const app = Fastify({
    logger,
    logController: new LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  const authority = port === 80 ? host : `${host}:${port}`;

  app.addHook("onRequest", async (request, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const requestHost = request.headers.host;
    if (requestHost !== authority && !(port === 80 && requestHost === `${host}:80`)
      && !(httpsOrigin && requestHost === httpsOrigin.host)) {
      return reply.code(400).send({ error: "Unexpected Host header" });
    }
  });

  app.setErrorHandler<FastifyError>((error, _, reply) => {
    if (error instanceof ChatContentError) return reply.code(error.statusCode).send({ error: error.message });
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: "Invalid request" });
    }
    app.log.error("HTTP request failed");
    return reply.code(500).send({ error: "Request failed" });
  });
  app.get("/healthz", async () => ({ status: "ok" }));
  if (chat) registerChat(app, chat, `http://${authority}`, httpsOrigin);

  return app;
}
