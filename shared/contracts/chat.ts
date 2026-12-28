import type { BriefingReference } from "./briefing.ts";
import type { SkillReport } from "./skill.ts";

export const maxMessageLength = 8_000;
export const requestIdPattern = "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$";

export type ConversationSummary = { id: number; title: string; isRoot: boolean; kind?: "briefing" | "skill"; routineId?: string };
export type ConversationList = { rootId: number; conversations: ConversationSummary[] };
export type CreateConversation = { requestId: string };

export function parseConversationId(value: string) {
  if (!/^[1-9]\d*$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

export type ChatImage = { mimeType: "image/png" | "image/jpeg"; data: string };
export type ChatCapabilities = { images: boolean; reasoning: boolean; web: boolean };
export type MemoryList = { memories: { id: string; text: string }[] };
export type Turn = { image?: ChatImage; effort?: "high"; text: string; requestId: string; briefingRequestId?: string };
export type TurnAccepted = { submissionId: number; entryId?: number };
export type RetryTurn = { submissionId: number };

export type ChatMessage = {
  id: number;
  role: "user" | "assistant";
  text: string;
  incomplete: boolean;
  image?: ChatImage;
  briefing?: BriefingReference;
  routineDraft?: true;
  skillOffer?: true;
  skillDraft?: true;
  skillReport?: { report: SkillReport; initial: boolean };
};

export type Transcript = { messages: ChatMessage[]; earlier: boolean };
export type Progress = {
  status: "idle" | "running" | "interrupted" | "failed";
  partial: string;
  activeSubmissionId?: number;
  activity?: string;
  effort?: "low" | "medium" | "high";
  stopped?: true;
  retrySubmissionId?: number;
  historySummaryFailed?: true;
};
