import type { RoutineWebSource } from "./routine-web.ts";
import type { BriefingActivity } from "./activity.ts";
import type { CalendarSettings, GitHubSettings, GmailSettings } from "./briefing.ts";

export const morningBriefingId = "morning-briefing";
export const morningBriefingName = "Morning briefing";
export const routineNameLimit = 80;
export const briefingSourceIds = ["calendar", "gmail", "github"] as const;
export type BriefingSourceId = typeof briefingSourceIds[number];
export const scheduleTimePattern = "^(?:[01][0-9]|2[0-3]):[0-5][0-9]$";

export type Schedule = { weekdays: number[]; localTime: string };
export const defaultBriefingSchedule: Schedule = { weekdays: [1, 2, 3, 4, 5], localTime: "08:00" };
export type RoutineConfiguration = {
  name: string;
  instructions?: string;
  webSources?: Pick<RoutineWebSource, "url">[];
  sourceIds: BriefingSourceId[];
  schedule: Schedule;
  timeZone: string;
};
export type CreateRoutine = Pick<RoutineConfiguration, "name" | "timeZone" | "schedule" | "sourceIds"> & { requestId: string };
export type VerifiedRoutineConfiguration = Omit<RoutineConfiguration, "webSources"> & { webSources?: RoutineWebSource[] };
export type RoutineSources = { calendar: CalendarSettings; gmail: GmailSettings; github: GitHubSettings };
export type BriefingRoutine = VerifiedRoutineConfiguration & {
  id: string;
  status: "off" | "enabled" | "paused";
  revision: number;
  conversationId: number | null;
  nextAt: string | null;
  recentRuns: BriefingActivity[];
};
export type SchedulePreview = {
  timeZone: string;
  upcoming: string[];
  sources: RoutineSources;
  canEnable: boolean;
  version: string;
};

export type RoutineDraft = VerifiedRoutineConfiguration & { type: "briefing" };
export type RoutineDraftPreview = {
  draft: RoutineDraft;
  preview: SchedulePreview;
  revision: number;
  savedRoutine?: Pick<BriefingRoutine, "id" | "status">;
};
