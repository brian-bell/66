export const watchUrl = "https://example.com/releases";
export const watchPrompt = `Watch ${watchUrl} every weekday at 9 and only tell me when the version changes.`;
export const watchNow = "2031-05-05T12:30:00.000Z";
export const watchExpiry = "2031-05-10T04:00:00.000Z";
export const watchWeekdays = [1, 2, 3, 4, 5];
export type FixtureWatchVersion = "v4" | "v5" | "unavailable";

export function watchDraftCall(question: unknown) {
  if (question !== watchPrompt) return;
  return { name: "draft_watch", args: {
    name: "Release page",
    source: { kind: "web", url: watchUrl },
    trigger: "version",
    schedule: { weekdays: watchWeekdays, localTime: "09:00" },
    timeZone: "America/New_York",
    expiresAt: watchExpiry,
  } };
}
