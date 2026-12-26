import type { BriefingReference } from "./briefing.ts";

type StartedBriefingActivity = BriefingReference & {
  conversationId: number;
  scheduledAt?: string;
  status: "running" | "succeeded" | "partial" | "failed" | "interrupted";
  reason?: string;
};

export type BriefingActivity = (StartedBriefingActivity | {
  requestId: string;
  conversationId: number;
  timeZone: string;
  scheduledAt: string;
  requestedAt?: never;
  status: "queued" | "skipped";
  reason?: string;
}) & { routineName?: string };
