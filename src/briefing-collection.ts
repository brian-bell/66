import type { BriefingRun, CalendarPreferences, CalendarResult, GitHubPreferences, GmailResult } from "../shared/contracts/briefing.ts";
import type { BriefingSourceId } from "../shared/contracts/routine.ts";
import type { CompletedBriefing } from "./briefing-context.ts";
import { collectAgenda } from "./calendar-agenda.ts";
import { collectGmail, defaultGmailQuery } from "./gmail-briefing.ts";
import { defaultGitHubPreferences, type openGitHub } from "./github-briefing.ts";
import type { GoogleReader } from "./google.ts";
import type { readRoutineWebSource } from "./routine-web.ts";

export const githubCollectionTimeoutMs = 5 * 60_000;
export const sourceCollectionTimeoutMs = 35_000;

export type RunPreferences = CalendarPreferences & {
  gmailQuery?: string;
  github?: GitHubPreferences;
  sourceIds?: BriefingSourceId[];
  webUrls?: string[];
};

type CollectedSources = Pick<CompletedBriefing, "calendar" | "gmail" | "github" | "web">;
type SourceReaders = {
  google: { calendar: GoogleReader; gmail: GoogleReader };
  github: Pick<ReturnType<typeof openGitHub>, "collect">;
  readWebSource: typeof readRoutineWebSource;
};

export async function collectBriefingSources(run: BriefingRun, preferences: RunPreferences,
  { google, github, readWebSource }: SourceReaders, stop: AbortSignal,
  saveProgress: (run: BriefingRun, gmailGrant?: string | null) => void): Promise<CollectedSources> {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(sourceCollectionTimeoutMs)]);
  let current: BriefingRun = { ...run, status: "running" };
  const includes = (source: BriefingSourceId) => preferences.sourceIds?.includes(source) ?? true;

  function commitProgress(update: Partial<CollectedSources>, gmailGrant?: string | null) {
    current = { ...current, ...update };
    if (!stop.aborted) saveProgress(current, gmailGrant);
  }

  async function calendar() {
    if (current.calendar) return current.calendar;
    if (!includes("calendar")) {
      return { status: "unavailable", reason: "excluded", events: [], conflictIds: [], coverage: [] } satisfies CalendarResult;
    }
    const result = await collectAgenda(google.calendar, preferences, run.date, run.requestedAt, signal)
      .catch((): CalendarResult => ({
        status: "unavailable", reason: "unavailable", events: [], conflictIds: [],
        coverage: preferences.calendarIds.map((calendarId) => ({ calendarId, status: "unavailable" })),
      }));
    commitProgress({ calendar: result });
    return result;
  }

  async function gmail() {
    if (current.gmail || !includes("gmail")) return current.gmail;
    const query = preferences.gmailQuery ?? defaultGmailQuery;
    const grant = google.gmail.grantId();
    const result = await collectGmail(google.gmail, query, signal);
    const sameConnection = grant === google.gmail.grantId();
    const saved = sameConnection || result.status === "unavailable" ? result
      : { status: "unavailable", query, reason: "connect", candidates: [] } satisfies GmailResult;
    commitProgress({ gmail: saved }, sameConnection ? grant ?? null : null);
    return saved;
  }

  async function reviews() {
    if (current.github || !includes("github")) return current.github;
    const signal = AbortSignal.any([stop, AbortSignal.timeout(githubCollectionTimeoutMs)]);
    const result = await github.collect(preferences.github ?? defaultGitHubPreferences, signal);
    commitProgress({ github: result });
    return result;
  }

  async function web() {
    if (!preferences.webUrls?.length && !current.web?.length) return;
    return Promise.all((preferences.webUrls ?? []).map(async (url) => {
      const saved = current.web?.find((source) => source.url === url);
      if (saved) return saved;
      const result = await readWebSource(url, signal)
        .catch(() => ({ url, status: "unavailable" as const, reason: "unreachable" as const }));
      commitProgress({ web: [...(current.web ?? []), result] });
      return result;
    }));
  }

  const [agenda, mail, pullRequests, pages] = await Promise.all([calendar(), gmail(), reviews(), web()]);
  return { calendar: agenda, gmail: mail, github: pullRequests, ...(pages && { web: pages }) };
}
