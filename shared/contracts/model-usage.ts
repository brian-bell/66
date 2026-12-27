export const usagePeriods = {
  today: "Today", "7d": "7 days", "30d": "30 days", "90d": "90 days",
  "this-month": "This month", "last-month": "Last month",
} as const;
export type UsagePeriod = keyof typeof usagePeriods;
export const usagePurposes = {
  chat: "Chat", "routine-draft": "Routine drafting", "briefing-question": "Briefing questions",
  "briefing-summary": "Briefing summaries", compaction: "Compaction", skill: "Skills",
  "reply-suggestion": "Reply suggestions",
} as const;
export type UsagePurpose = keyof typeof usagePurposes;

export type UsageTotals = {
  requests: number;
  cutOff: number;
  errors: number;
  estimatedUsd: number | null;
  estimatedRequests: number;
  input: number | null;
  output: number | null;
  cached: number | null;
  cacheWrite: number | null;
  reasoning: number | null;
  requestsWithTokens: number;
};

export type ModelUsage = {
  from: string;
  to: string;
  timeZone: string;
  trackingSince: string;
  total: UsageTotals;
  models: (UsageTotals & { model: string })[];
  purposes: (UsageTotals & { purpose: UsagePurpose })[];
  actual: {
    scope: "cloudflare-account";
    usd: number | null;
    hoursReported: number;
    fullHours: number;
    partial: boolean;
    invoiceModels: { models: { model: string; usd: number }[]; partial: boolean } | null;
  };
};
