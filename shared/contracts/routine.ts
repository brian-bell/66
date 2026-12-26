import type { BriefingActivity } from "./activity.ts";
import type { CalendarSettings, GitHubSettings, GmailSettings } from "./briefing.ts";

export const morningBriefingId = "morning-briefing";
export const scheduleTimePattern = "^(?:[01][0-9]|2[0-3]):[0-5][0-9]$";

export type Schedule = { weekdays: number[]; localTime: string };
export type RoutineSources = { calendar: CalendarSettings; gmail: GmailSettings; github: GitHubSettings };
export type MorningRoutine = {
  schedule: Schedule;
  timeZone: string;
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
