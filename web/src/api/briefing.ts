import type { BriefingActivity } from "../../../shared/contracts/activity.ts";
import { queryOptions } from "@tanstack/react-query";
import type {
  BriefingRun, CalendarPreferences, CalendarSettings, GitHubPreferences, GitHubSettings, GmailSettings,
} from "../../../shared/contracts/briefing.ts";
import { apiFetch } from "./auth.ts";
import { ChatRequestError } from "./chat.ts";

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw new ChatRequestError(response.status);
  return response.json();
}

const settingsUrl = "/api/settings/calendar";
const gmailSettingsUrl = "/api/settings/gmail";
const githubSettingsUrl = "/api/settings/github";
export const calendarSettings = queryOptions({
  queryKey: ["calendar-settings"],
  queryFn: async ({ signal }) => readJson<CalendarSettings>(await apiFetch(settingsUrl, { signal })),
});
export const gmailSettings = queryOptions({
  queryKey: ["gmail-settings"],
  queryFn: async ({ signal }) => readJson<GmailSettings>(await apiFetch(gmailSettingsUrl, { signal })),
});
export const githubSettings = queryOptions({
  queryKey: ["github-settings"],
  queryFn: async ({ signal }) => readJson<GitHubSettings>(await apiFetch(githubSettingsUrl, { signal })),
});

export const briefingRuns = (threadId: number) => queryOptions({
  queryKey: ["briefing-runs", threadId],
  queryFn: async ({ signal }) => readJson<BriefingRun[]>(
    await apiFetch(`/api/conversations/${threadId}/briefings`, { signal })),
  refetchInterval: (query) => query.state.data?.some((run) =>
    run.status === "running" || (run.status === "completed" && run.summary?.status === "pending")) ? 1000 : false,
});

export const briefingActivity = queryOptions({
  queryKey: ["briefing-activity"],
  queryFn: async ({ signal }) => readJson<BriefingActivity[]>(await apiFetch("/api/activity", { signal })),
  refetchInterval: (query) => query.state.data?.some(({ status }) => status === "running" || status === "queued") ? 1000 : 5000,
});

export const briefingRun = (threadId: number, requestId: string) => queryOptions({
  queryKey: ["briefing-run", threadId, requestId],
  queryFn: async ({ signal }) => readJson<BriefingRun>(
    await apiFetch(`/api/conversations/${threadId}/briefings/${requestId}`, { signal })),
  refetchInterval: ({ state: { data } }) =>
    data?.status === "running" || (data?.status === "completed" && data.summary?.status === "pending") ? 1000 : false,
});

async function post<T>(url: string, body: object, timeoutMs = 15_000) {
  return readJson<T>(await apiFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  }));
}

export const startBriefing = (requestId: string, routineId?: string) => post<BriefingRun>("/api/briefings", { requestId, routineId });
export const saveCalendarSettings = (preferences: CalendarPreferences) => post<CalendarSettings>(settingsUrl, preferences);
export const connectGoogle = () => post<{ url: string }>("/api/connections/google", {});
export const connectGmail = () => post<{ url: string }>("/api/connections/gmail", {});
export const saveGmailSettings = (query: string) => post<GmailSettings>(gmailSettingsUrl, { query });
export const saveGitHubSettings = (settings: GitHubPreferences) => post<GitHubSettings>(githubSettingsUrl, settings);
export const suggestGmailReply = (requestId: string, messageId: string) =>
  post<{ text: string }>(`/api/briefings/${requestId}/gmail/reply`, { messageId }, 125_000);
