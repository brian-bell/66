import type { WebBriefingSource } from "./routine-web.ts";
import type { BriefingSourceId } from "./routine.ts";

export const maxCalendars = 8;
export const maxCalendarIdLength = 512;
export const maxGmailQueryLength = 500;
export const gmailMessageIdPattern = "^[a-zA-Z0-9_-]{1,128}$";
export const maxGitHubTeams = 24;

export type CalendarPreferences = { calendarIds: string[]; timeZone: string };
export type GoogleStatus = "unconfigured" | "disconnected" | "connected" | "reconnect";
export type CalendarSettings = CalendarPreferences & { google: GoogleStatus };
export type GmailSettings = { query: string; google: GoogleStatus };
export type GitHubPreferences = { login: string; teams: string[] };
export type GitHubSettings = GitHubPreferences & { credentials: "missing" | "invalid" | "configured" };

export type CalendarEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  url?: string;
};

export type CalendarCoverage = {
  calendarId: string;
  status: "available" | "incomplete" | "unavailable";
};

export type CalendarResult = {
  status: "available" | "partial" | "unavailable";
  reason?: "unconfigured" | "connect" | "unavailable" | "excluded";
  coverage: CalendarCoverage[];
  events: CalendarEvent[];
  nextEventId?: string;
  conflictIds: string[];
};

export type GmailCandidate = { id: string; subject: string; from: string; receivedAt?: string; url: string };
export type GmailResult = {
  status: "available" | "partial" | "unavailable";
  reason?: "unconfigured" | "connect" | "unavailable" | "api_disabled";
  query: string;
  candidates: GmailCandidate[];
};

export type GitHubCoverage = {
  repository: string;
  status: "available" | "incomplete" | "unavailable";
  reason?: "installation" | "credentials" | "permissions" | "rate_limited" | "timeout" | "unavailable";
};
export type GitHubReview = {
  repository: string;
  number: number;
  title: string;
  url: string;
  direct: boolean;
  teams: string[];
  updatedAt?: string;
};
export type GitHubResult = {
  status: "available" | "partial" | "unavailable";
  reason?: "setup" | NonNullable<GitHubCoverage["reason"]>;
  coverage: GitHubCoverage[];
  reviews: GitHubReview[];
};

export type BriefingReference = { requestId: string; requestedAt: string; timeZone: string };
export type BriefingSummary = { status: "pending" | "failed" } | { status: "ready"; text: string };

export type BriefingRun = {
  requestId: string;
  routineName?: string;
  instructions?: string;
  web?: WebBriefingSource[];
  sourceIds?: BriefingSourceId[];
  conversationId: number;
  requestedAt: string;
  date: string;
  timeZone: string;
} & (
  | { status: "running" | "interrupted" | "failed"; calendar?: CalendarResult; gmail?: GmailResult; github?: GitHubResult }
  | { status: "completed"; calendar: CalendarResult; gmail?: GmailResult; github?: GitHubResult; summary?: BriefingSummary }
);
