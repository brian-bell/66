import type { ChatParts } from "./chat-files.ts";
import type { BriefingReference } from "./briefing.ts";
import type { SkillReport } from "./skill.ts";

export const maxMessageLength = 8_000;
export const requestIdPattern = "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$";

export type ConversationScope = { mode?: "temporary" | "project"; projectId?: string };
export type ConversationSummary = ConversationScope & { id: number; title: string; isRoot: boolean; kind?: "briefing" | "skill"; routineId?: string };
export type ConversationList = { rootId: number; conversations: ConversationSummary[] };
export type ChatVisibility = { hidden: boolean; canHide: boolean };
export type ChatVisibilityChange = { hidden: boolean; expectedTitle?: string };
export type CreateConversation = ConversationScope & { requestId: string };

export function parseConversationId(value: string) {
  if (!/^[1-9]\d*$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

export type ChatImage = { mimeType: "image/png" | "image/jpeg"; data: string };
export type ChatCapabilities = { images: boolean; reasoning: boolean; web: boolean; files?: boolean; artifacts?: boolean; conversationControls?: true; privateContext?: true; watches?: true };
export type MemorySource = { conversationId: number; entryId: number };
export type CreateMemory = {
  text: string;
  kind?: "preference" | "decision";
  topic?: string;
  source?: MemorySource;
  projectId?: string;
};
export type Memory = Omit<CreateMemory, "source"> & {
  id: string;
  source?: MemorySource & { timestamp: number };
  createdAt?: number;
  updatedAt?: number;
  revision?: number;
};
export type UpdateMemory = { text: string; baseRevision: number; source?: MemorySource };
export type MemoryList = { memories: Memory[] };
export type RetrievedMemory = Memory & { reason: string; scope: "personal" | "project" };
export type TurnContext = { memories: RetrievedMemory[] };
export type ProjectInput = { name: string; conversationIds: number[]; memoryIds: string[]; fileIds: string[] };
export type ChatProject = ProjectInput & { id: string; revision: number };
export type ProjectList = { projects: ChatProject[] };
export type Turn = { parts?: ChatParts; image?: ChatImage; effort?: "high"; text: string; requestId: string; briefingRequestId?: string };
export type TurnAccepted = { submissionId: number; entryId?: number };
export type RetryTurn = { submissionId: number };

export type ChatControl =
  | { action: "steer"; requestId: string; targetSubmissionId: number; text: string }
  | { action: "queue" | "edit"; requestId: string; text: string }
  | { action: "cancel"; requestId: string }
  | { action: "resume" };
export type ChatControlItem = {
  requestId: string;
  text: string;
  kind: "steer" | "followUp";
  status: "queued" | "applied" | "sent" | "cancelled";
  targetSubmissionId?: number;
  entryId?: number;
};
export type ChatControls = { paused: boolean; items: ChatControlItem[] };
export type ChatRevision = {
  action: "regenerate" | "edit" | "branch" | "continue";
  requestId: string;
  entryId: number;
  text?: string;
};
export type ChatRevisionAccepted = { conversationId: number; submissionId?: number; entryId?: number };

export type ChatMessage = {
  id: number;
  role: "user" | "assistant";
  text: string;
  incomplete: boolean;
  completion?: "stopped" | "failed" | "length";
  continuationOf?: number;
  image?: ChatImage;
  parts?: ChatParts;
  briefing?: BriefingReference;
  routineDraft?: true;
  watchDraft?: true;
  watchAlert?: true;
  skillOffer?: true;
  skillDraft?: true;
  skillReport?: { report: SkillReport; initial: boolean };
};

export type Transcript = { messages: ChatMessage[]; earlier: boolean; later?: boolean };
export type Progress = {
  status: "idle" | "running" | "interrupted" | "failed";
  partial: string;
  activeSubmissionId?: number;
  activity?: string;
  effort?: "low" | "medium" | "high";
  stopped?: true;
  retrySubmissionId?: number;
  historySummaryFailed?: true;
  controls?: ChatControls;
};
