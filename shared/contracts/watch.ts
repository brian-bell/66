import type { Schedule } from "./routine.ts";

export type WatchSource =
  | { kind: "web"; url: string }
  | { kind: "github"; owner: string; repo: string; number: number };
export type WatchDestination =
  | { kind: "activity" }
  | { kind: "conversation"; conversationId: number };
export type WatchTrigger = "version" | "change" | "checks-fail";
export type WatchConfiguration = {
  name: string;
  source: WatchSource;
  trigger: WatchTrigger;
  schedule: Schedule;
  timeZone: string;
  quietHours?: { start: string; end: string };
  expiresAt: string;
  destination: WatchDestination;
};
export type WatchBaseline = { value: string; observedAt: string; url: string };
export type WatchPreview = {
  id: string;
  revision: number;
  configuration: WatchConfiguration;
  baseline?: WatchBaseline;
  coverageGap?: string;
  nextAt: string | null;
  exampleAlert: string;
  canStart: boolean;
};
export type WatchCheck = {
  scheduledAt: string;
  checkedAt: string;
  status: "unchanged" | "changed" | "unavailable";
  detail: string;
};
export type WatchAlert = {
  id: string;
  createdAt: string;
  text: string;
  url: string;
};
export type Watch = {
  id: string;
  revision: number;
  configuration: WatchConfiguration;
  state: "active" | "cancelled" | "expired";
  baseline: WatchBaseline;
  nextAt: string | null;
  coverageGap?: string;
  checks: WatchCheck[];
  alerts: WatchAlert[];
};
export type WatchDraft = {
  revision: number;
  configuration: WatchConfiguration;
  preview?: WatchPreview;
  watch?: Watch;
};

export type WatchPullRequest =
  | { kind: "available"; head: string; checks: { name: string; status: "pending" | "passed" | "failed"; url?: string }[]; url: string }
  | { kind: "unavailable"; reason: string };
