import type { BriefingReference } from "./briefing.ts";

export type BriefingActivity = BriefingReference & {
  conversationId: number;
  status: "running" | "succeeded" | "partial" | "failed" | "interrupted";
  reason?: string;
};
