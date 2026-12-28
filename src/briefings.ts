import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  maxCalendarIdLength, maxCalendars, type BriefingRun, type CalendarPreferences, type GitHubPreferences,
} from "../shared/contracts/briefing.ts";
import type { BriefingActivity } from "../shared/contracts/activity.ts";
import { briefingActivity } from "./briefing-activity.ts";
import type { ChatSourceRequest } from "./chat-sources.ts";
import { briefingDate, collectAgenda } from "./calendar-agenda.ts";
import { collectBriefingSources, githubCollectionTimeoutMs, type RunPreferences } from "./briefing-collection.ts";
import type { CompletedBriefing, SummarizeBriefing } from "./briefing-context.ts";
import { hostTransaction, openRoutineDispatches, sameRoutineWake, type BriefingDispatch, type RoutineWake } from "./routine-dispatch.ts";
import { openRoutines } from "./morning-routine.ts";
import { morningBriefingId, morningBriefingName, type BriefingRoutine, type Schedule } from "../shared/contracts/routine.ts";
import { collectGmail, defaultGmailQuery, gmailReplyExcerpt, type DraftReply } from "./gmail-briefing.ts";
import { defaultGitHubPreferences, openGitHub, type GitHubCredentials } from "./github-briefing.ts";
import { readRoutineWebSource, verifyRoutineWebSource, type RoutineWeb } from "./routine-web.ts";
import { GoogleConnectionRequired, openGoogle } from "./google.ts";

function agendaEvidence({ status, reason, events, conflictIds }: CompletedBriefing["calendar"]) {
  const conflicts = new Set(conflictIds);
  return { status, reason, total: events.length, events: events.slice(0, 24).map(({ id, ...event }) =>
    ({ ...event, overlaps: conflicts.has(id) })) };
}

function reviewEvidence({ status, reason, reviews }: NonNullable<CompletedBriefing["github"]>) {
  return { status, reason, total: reviews.length, reviews: reviews.slice(0, 16).map(({ teams, ...review }) =>
    ({ ...review, teams: teams.slice(0, 3) })) };
}

const runLifetimeMs = 2 * githubCollectionTimeoutMs;
const defaultCatchUpMs = 2 * 60 * 60_000;
const wakeCheckMs = 30_000;
const resultRetryDelaysMs = [100, 300];

export function validCalendarPreferences({ calendarIds, timeZone }: CalendarPreferences) {
  if (!Array.isArray(calendarIds) || !calendarIds.length || calendarIds.length > maxCalendars ||
    calendarIds.some((id) => typeof id !== "string" || !id || id.length > maxCalendarIdLength ||
      /[\s\u0000-\u001f\u007f/\\]/u.test(id) || id === "." || id === "..") ||
    new Set(calendarIds).size !== calendarIds.length || typeof timeZone !== "string" ||
    !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timeZone)) return false;
  try {
    briefingDate(new Date().toISOString(), timeZone);
    return true;
  } catch {
    return false;
  }
}

type OpenOptions = {
  path: string;
  keyPath: string;
  redirectUri: string;
  google?: { clientId: string; clientSecret: string };
  github?: GitHubCredentials;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
  onError?: () => void;
  onScheduleError?: () => void;
  armRoutineWake?: (wake: RoutineWake | null) => Promise<void>;
  resolveRoutineThread?: (routine: Pick<BriefingRoutine, "id" | "name">) => Promise<number>;
  catchUpMs?: number;
  draftReply?: DraftReply;
  readWebSource?: typeof readRoutineWebSource;
  verifyWebSource?: RoutineWeb["verify"];
  summarize?: SummarizeBriefing;
};

export function openBriefings(options: OpenOptions) {
  const database = new DatabaseSync(options.path);
  database.exec(`
    CREATE TABLE IF NOT EXISTS calendar_preferences (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS briefing_runs (
      request_id TEXT PRIMARY KEY,
      conversation_id INTEGER NOT NULL,
      requested_at TEXT NOT NULL,
      preferences TEXT NOT NULL,
      value TEXT NOT NULL,
      gmail_grant_id TEXT
    );
    CREATE INDEX IF NOT EXISTS briefing_runs_by_conversation
    ON briefing_runs (conversation_id, requested_at DESC, request_id DESC)
  `);
  if (!database.prepare("PRAGMA table_info(briefing_runs)").all().some(({ name }) => name === "gmail_grant_id")) {
    database.exec("ALTER TABLE briefing_runs ADD COLUMN gmail_grant_id TEXT");
  }
  database.exec(`
    CREATE TABLE IF NOT EXISTS gmail_preferences (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      query TEXT NOT NULL
    )
  `);
  database.exec(`
    CREATE TABLE IF NOT EXISTS github_preferences (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      value TEXT NOT NULL
    )
  `);
  const google = openGoogle(database, options.keyPath, options.redirectUri, options.google, options.fetch);
  const github = openGitHub(options.github, options.fetch);
  const readSettings = database.prepare("SELECT value FROM calendar_preferences WHERE singleton = 1");
  const saveSettings = database.prepare(`
    INSERT INTO calendar_preferences (singleton, value) VALUES (1, ?)
    ON CONFLICT (singleton) DO UPDATE SET value = excluded.value
  `);
  const readGmailQuery = database.prepare("SELECT query FROM gmail_preferences WHERE singleton = 1");
  const saveGmailQuery = database.prepare(`
    INSERT INTO gmail_preferences (singleton, query) VALUES (1, ?)
    ON CONFLICT (singleton) DO UPDATE SET query = excluded.query
  `);
  const readGitHub = database.prepare("SELECT value FROM github_preferences WHERE singleton = 1");
  const saveGitHub = database.prepare(`
    INSERT INTO github_preferences (singleton, value) VALUES (1, ?)
    ON CONFLICT (singleton) DO UPDATE SET value = excluded.value
  `);
  const readRun = database.prepare("SELECT value, gmail_grant_id FROM briefing_runs WHERE request_id = ?");
  const savedBriefing = database.prepare(`
    SELECT value FROM briefing_runs WHERE json_extract(value, '$.status') = 'completed'
      AND ($date IS NULL OR json_extract(value, '$.date') = $date)
      AND ($name IS NULL OR coalesce(json_extract(value, '$.routineName'), $morning) = $name COLLATE NOCASE)
    ORDER BY requested_at DESC, rowid DESC LIMIT 1
  `);
  const latestComplete = database.prepare(`
    SELECT value FROM briefing_runs WHERE conversation_id = ? AND json_extract(value, '$.status') = 'completed'
    ORDER BY requested_at DESC, rowid DESC LIMIT 1
  `);
  const priorDigests = database.prepare(`
    SELECT json_extract(value, '$.date') AS date, json_extract(value, '$.summary.text') AS text
    FROM briefing_runs WHERE conversation_id = ? AND rowid < (SELECT rowid FROM briefing_runs WHERE request_id = ?)
      AND json_extract(value, '$.summary.status') = 'ready'
    ORDER BY requested_at DESC, rowid DESC LIMIT 4
  `);
  const insertRun = database.prepare(`
    INSERT INTO briefing_runs (request_id, conversation_id, requested_at, preferences, value) VALUES (?, ?, ?, ?, ?)
  `);
  const updateRun = database.prepare("UPDATE briefing_runs SET value = ? WHERE request_id = ?");
  const updateGmail = database.prepare("UPDATE briefing_runs SET value = ?, gmail_grant_id = ? WHERE request_id = ?");
  const list = database.prepare(`
    SELECT value FROM briefing_runs WHERE conversation_id = ? ORDER BY requested_at DESC, rowid DESC LIMIT 20
  `);
  const dispatches = openRoutineDispatches(database);
  const history = database.prepare(`
    SELECT r.value, d.scheduled_at, r.request_id, r.conversation_id, d.time_zone, d.status, d.reason, d.routine_id,
           COALESCE(d.scheduled_at, r.requested_at) AS sort_at, r.rowid AS sort_id
    FROM briefing_runs r LEFT JOIN routine_dispatches d ON d.request_id = r.request_id
    WHERE $routine IS NULL OR r.conversation_id = $conversation OR d.routine_id = $routine
    UNION ALL
    SELECT NULL, d.scheduled_at, d.request_id, d.conversation_id, d.time_zone, d.status, d.reason, d.routine_id, d.scheduled_at, d.rowid
    FROM routine_dispatches d
    WHERE NOT EXISTS (SELECT 1 FROM briefing_runs r WHERE r.request_id = d.request_id)
      AND ($routine IS NULL OR d.routine_id = $routine)
    ORDER BY sort_at DESC, sort_id DESC LIMIT $limit
  `);
  const unfinished = database.prepare(`
    SELECT value, preferences FROM briefing_runs
    WHERE json_extract(value, '$.status') = 'running' OR json_extract(value, '$.summary.status') = 'pending'
  `);
  const now = options.now ?? (() => new Date());
  const active = new Map<string, Promise<void>>();
  const unsavedFailures = new Set<string>();
  const stop = new AbortController();
  const threadAssignments = new Map<string, Promise<number>>();
  let wakeCheck: ReturnType<typeof setInterval> | undefined;
  let arms = Promise.resolve();

  function settings(): CalendarPreferences {
    const saved = readSettings.get();
    return saved ? JSON.parse(String(saved.value)) as CalendarPreferences
      : { calendarIds: ["primary"], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }

  function gmailQuery() {
    return String(readGmailQuery.get()?.query ?? defaultGmailQuery);
  }

  function githubPreferences(): GitHubPreferences {
    const saved = readGitHub.get();
    if (!saved) return defaultGitHubPreferences;
    const { login, teams } = JSON.parse(String(saved.value)) as GitHubPreferences;
    return { login, teams };
  }

  function calendarSettings() {
    return { ...settings(), google: google.calendar.status() };
  }

  function gmailSettings() {
    return { query: gmailQuery(), google: google.gmail.status() };
  }

  function githubSettings() {
    return { ...githubPreferences(), credentials: github.status };
  }

  function failedResult(checkpoint: BriefingRun): BriefingRun {
    return checkpoint.status === "completed" ? { ...checkpoint, summary: { status: "failed" } }
      : { ...checkpoint, status: "failed" };
  }

  function visibleRun(value: unknown): BriefingRun {
    const run = JSON.parse(String(value)) as BriefingRun;
    return unsavedFailures.has(run.requestId) ? failedResult(run) : run;
  }

  function activity(limit = -1, routineId: string | null = null, conversationId: number | null = null): BriefingActivity[] {
    return history.all({ $limit: limit, $routine: routineId, $conversation: conversationId }).map(({ value, scheduled_at, request_id, conversation_id, time_zone, status, reason, routine_id }) =>
      value ? briefingActivity(visibleRun(value), scheduled_at ? String(scheduled_at) : undefined)
        : {
          requestId: String(request_id), conversationId: Number(conversation_id), scheduledAt: String(scheduled_at),
          timeZone: String(time_zone), status: status === "skipped" ? "skipped" : "queued",
          reason: reason ? String(reason) : undefined,
          routineName: routine_id === morningBriefingId ? undefined : routines.forId(String(routine_id))?.configuration().name,
        });
  }

  const routines = openRoutines(database, () => ({
    calendar: calendarSettings(), gmail: gmailSettings(), github: githubSettings(),
  }), now, (id, conversationId) => activity(5, id, conversationId), dispatches);
  const routine = routines.forId(morningBriefingId)!;

  // Retry the serialized result, not collection or generation.
  async function saveResult(result: BriefingRun, checkpoint: BriefingRun) {
    const value = JSON.stringify(result);
    const { signal } = stop;
    for (const wait of [0, ...resultRetryDelaysMs]) {
      if (signal.aborted) return false;
      if (wait) {
        try {
          await delay(wait, undefined, { signal });
        } catch (error) {
          if (signal.aborted) return false;
          throw error;
        }
      }
      if (signal.aborted) return false;
      try {
        updateRun.run(value, result.requestId);
        return true;
      } catch {
        continue;
      }
    }
    try {
      updateRun.run(JSON.stringify(failedResult(checkpoint)), result.requestId);
    } catch {
      // Keep a terminal view even if the database cannot accept a failure status.
      unsavedFailures.add(result.requestId);
    }
    options.onError?.();
    return false;
  }

  async function saveSummary(run: CompletedBriefing) {
    if (!options.summarize || run.summary?.status !== "pending" || stop.signal.aborted) return;
    let summary: NonNullable<CompletedBriefing["summary"]>;
    try {
      const earlier = run.instructions ? priorDigests.all(run.conversationId, run.requestId)
        .map(({ date, text }) => ({ date: String(date), text: String(text) })) : undefined;
      const text = await options.summarize(run, stop.signal, earlier);
      summary = { status: "ready", text };
    } catch {
      summary = { status: "failed" };
    }
    await saveResult({ ...run, summary }, run);
  }

  function launch(run: BriefingRun, preferences: RunPreferences) {
    if (active.has(run.requestId) || unsavedFailures.has(run.requestId) || stop.signal.aborted) return;
    if (run.status !== "completed" && now().getTime() - Date.parse(run.requestedAt) > runLifetimeMs) {
      updateRun.run(JSON.stringify({ ...run, status: "interrupted" }), run.requestId);
      return;
    }

    const pending = (async () => {
      if (run.status === "completed") return saveSummary(run);
      let checkpoint: BriefingRun = run;
      const sources = await collectBriefingSources(run, preferences, {
        google, github, readWebSource: options.readWebSource ?? readRoutineWebSource,
      }, stop.signal, (progress, gmailGrant) => {
        const value = JSON.stringify(progress);
        if (gmailGrant === undefined) updateRun.run(value, run.requestId);
        else updateGmail.run(value, gmailGrant, run.requestId);
        checkpoint = progress;
      });
      if (!stop.signal.aborted) {
        const completed: CompletedBriefing = {
          ...run, ...sources, status: "completed",
          summary: options.summarize ? { status: "pending" } : undefined,
        };
        if (await saveResult(completed, checkpoint)) await saveSummary(completed);
      }
    })().catch(() => options.onError?.()).finally(() => active.delete(run.requestId));
    active.set(run.requestId, pending);
  }

  function start(requestId: string, conversationId: number, dispatch?: BriefingDispatch, custom?: Pick<BriefingRoutine, "name" | "sourceIds" | "timeZone" | "instructions" | "webSources">): BriefingRun {
    const previous = readRun.get(requestId);
    if (previous) return visibleRun(previous.value);
    const calendar = settings();
    const timeZone = dispatch?.timeZone ?? custom?.timeZone ?? calendar.timeZone;
    const webUrls = custom?.webSources?.map(({ url }) => url);
    const preferences = { ...calendar, timeZone, gmailQuery: gmailQuery(), github: githubPreferences(), sourceIds: custom?.sourceIds, webUrls };
    const requestedAt = now().toISOString();
    const run = {
      requestId, conversationId, requestedAt, timeZone,
      ...(custom && { routineName: custom.name, sourceIds: custom.sourceIds }),
      ...(custom?.instructions && { instructions: custom.instructions }),
      ...(webUrls?.length && { web: [] }),
      date: briefingDate(dispatch?.scheduledAt ?? requestedAt, timeZone), status: "running",
    } satisfies BriefingRun;
    insertRun.run(requestId, conversationId, requestedAt, JSON.stringify(preferences), JSON.stringify(run));
    launch(run, preferences);
    return run;
  }

  async function ensureRoutineThread(id: string) {
    const routine = routines.forId(id);
    if (!routine) throw new Error("Routine does not exist");
    const saved = routine.configuration();
    if (saved.conversationId !== null) return saved.conversationId;
    const pending = threadAssignments.get(id);
    if (pending) return pending;
    const resolve = options.resolveRoutineThread;
    if (!resolve) throw new Error("Routine conversation is unavailable");
    const assignment = Promise.resolve().then(async () => {
      const conversationId = await resolve(saved);
      routine.attachConversation(conversationId);
      return conversationId;
    }).finally(() => threadAssignments.delete(id)).then((conversationId) => {
      checkSchedule();
      return conversationId;
    });
    threadAssignments.set(id, assignment);
    return assignment;
  }

  function scanSchedule(expected?: RoutineWake) {
    if (stop.signal.aborted) return;
    if (expected) {
      const saved = routines.forId(expected.routineId ?? morningBriefingId);
      if (!saved || !sameRoutineWake(saved.wake(), expected)) return;
    }

    let nextWake: RoutineWake | null = null;
    for (const id of routines.enabledIds()) {
      const scheduledRoutine = routines.forId(id);
      if (!scheduledRoutine) continue;
      try {
        if (scheduledRoutine.configuration().conversationId === null) {
          if (options.resolveRoutineThread && !threadAssignments.has(id)) {
            void ensureRoutineThread(id).catch(() => options.onScheduleError?.());
          }
          continue;
        }
        const claim = scheduledRoutine.claimDue(options.catchUpMs ?? defaultCatchUpMs);
        if (claim?.wake && (!nextWake || Date.parse(claim.wake.dueAt) < Date.parse(nextWake.dueAt))) {
          nextWake = claim.wake;
        }
        if (claim?.dispatch) {
          const dispatch = claim.dispatch;
          const custom = id === morningBriefingId ? undefined : scheduledRoutine.configuration();
          start(dispatch.requestId, dispatch.conversationId, dispatch, custom);
          dispatches.acknowledge(dispatch.requestId);
        }
      } catch {
        options.onScheduleError?.();
      }
    }
    const arm = options.armRoutineWake;
    if (arm) {
      arms = arms.then(() => stop.signal.aborted ? undefined : arm(nextWake))
        .catch(() => options.onScheduleError?.());
    }
  }

  function checkSchedule(expected?: RoutineWake) {
    try {
      scanSchedule(expected);
    } catch {
      options.onScheduleError?.();
    }
  }

  return {
    google,
    routine,
    routines,
    async finishRoutineSave(saved: BriefingRoutine) {
      checkSchedule();
      const assignment = threadAssignments.get(saved.id);
      if (!assignment) return saved;
      await Promise.allSettled([assignment]);
      return routines.forId(saved.id)!.get();
    },
    async previewSchedule(id: string, schedule: Schedule) {
      const routine = routines.forId(id);
      if (!routine) return;
      const { webSources } = routine.configuration();
      if (webSources?.length && !webSources.some(({ verification }) => verification?.status === "readable")) {
        const verify = options.verifyWebSource ?? verifyRoutineWebSource;
        const checkedAt = new Date().toISOString();
        const checks = await Promise.all(webSources.map(async ({ url }) => ({
          url, verification: { status: await verify(url), checkedAt },
        })));
        routine.updateWebChecks(checks);
      }
      return routine.preview(schedule);
    },
    settings: calendarSettings,
    saveSettings(preferences: CalendarPreferences) {
      hostTransaction(database, () => {
        saveSettings.run(JSON.stringify(preferences));
        routine.updateTimeZone(preferences.timeZone);
      });
      checkSchedule();
      return calendarSettings();
    },
    gmailSettings,
    saveGmailSettings(query: string) {
      saveGmailQuery.run(query);
      return { query, google: google.gmail.status() };
    },
    githubSettings,
    saveGitHubSettings(preferences: GitHubPreferences) {
      saveGitHub.run(JSON.stringify(preferences));
      return { ...preferences, credentials: github.status };
    },
    start,
    ensureRoutineThread,
    list(conversationId: number): BriefingRun[] {
      return list.all(conversationId).map(({ value }) => visibleRun(value));
    },
    activity,
    getRun(conversationId: number, requestId: string): BriefingRun | undefined {
      const row = readRun.get(requestId);
      const run = row && visibleRun(row.value);
      return run?.conversationId === conversationId ? run : undefined;
    },
    completedRun(conversationId: number, requestId?: string): CompletedBriefing | undefined {
      const row = requestId ? readRun.get(requestId) : latestComplete.get(conversationId);
      const run = row && visibleRun(row.value);
      if (run?.status === "completed" && run.conversationId === conversationId) return run;
      return undefined;
    },
    async readChatSource({ source, date, query, messageId, routineName }: ChatSourceRequest, signal: AbortSignal) {
      const checkedAt = now().toISOString();
      const preferences = settings();
      const current = { source, checkedAt, timeZone: preferences.timeZone };
      const scoped = AbortSignal.any([stop.signal, signal]);
      if (source === "briefing") {
        const row = savedBriefing.get({ date: date ?? null, name: routineName?.trim() || null, morning: morningBriefingName });
        const run = row && visibleRun(row.value);
        if (run?.status !== "completed") return { source, status: "unavailable", reason: "No matching saved briefing." };
        return { source, status: run.status, date: run.date, timeZone: run.timeZone, requestedAt: run.requestedAt,
          name: run.routineName ?? morningBriefingName, summary: run.summary?.status === "ready" ? run.summary.text.slice(0, 3000) : undefined,
          calendar: agendaEvidence(run.calendar), gmail: run.gmail && { status: run.gmail.status, candidates: run.gmail.candidates },
          github: run.github && reviewEvidence(run.github), web: run.web?.map(({ url, status, title }) => ({ url, status, title })) };
      }
      if (source === "calendar") {
        const day = date ?? briefingDate(checkedAt, preferences.timeZone);
        const agenda = await collectAgenda(google.calendar, preferences, day, checkedAt, scoped);
        return { ...current, date: day, ...agendaEvidence(agenda) };
      }
      if (source === "github") return { ...current, ...reviewEvidence(await github.collect(githubPreferences(), scoped)) };
      const grant = google.gmail.grantId();
      if (!grant) return { ...current, status: "unavailable", reason: "connect" };
      const data = messageId ? { messageId, excerpt: await gmailReplyExcerpt(google.gmail, messageId, scoped) }
        : await collectGmail(google.gmail, query?.trim() || gmailQuery(), scoped);
      if (google.gmail.grantId() !== grant) return { ...current, status: "unavailable", reason: "connect" };
      return { ...current, ...data };
    },
    async suggestReply(requestId: string, messageId: string) {
      const row = readRun.get(requestId);
      if (!row) return;
      const run = JSON.parse(String(row.value)) as BriefingRun;
      const candidate = run.gmail?.candidates.find(({ id }) => id === messageId);
      if (!candidate) return;
      const grant = google.gmail.grantId();
      if (!grant || row.gmail_grant_id !== grant) throw new GoogleConnectionRequired("connect");
      if (!options.draftReply) throw new Error("Reply suggestions are unavailable");
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(30_000)]);
      const excerpt = await gmailReplyExcerpt(google.gmail, candidate.id, signal);
      if (google.gmail.grantId() !== grant) throw new GoogleConnectionRequired("connect");
      return { text: await options.draftReply({ subject: candidate.subject, excerpt }, stop.signal) };
    },
    checkSchedule,
    resume() {
      for (const row of unfinished.all()) {
        launch(JSON.parse(String(row.value)) as BriefingRun, JSON.parse(String(row.preferences)) as RunPreferences);
      }
      checkSchedule();
      if ((options.armRoutineWake || options.resolveRoutineThread) && !wakeCheck) {
        wakeCheck = setInterval(checkSchedule, wakeCheckMs);
        wakeCheck.unref();
      }
    },
    async close() {
      stop.abort();
      clearInterval(wakeCheck);
      github.close();
      await Promise.allSettled(threadAssignments.values());
      await Promise.all([arms, google.close(), ...active.values()]);
      database.close();
    },
  };
}

export type Briefings = ReturnType<typeof openBriefings>;
