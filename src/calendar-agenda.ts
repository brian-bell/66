import { setTimeout } from "node:timers/promises";
import { Temporal } from "@js-temporal/polyfill";
import type { CalendarCoverage, CalendarEvent, CalendarPreferences, CalendarResult } from "../shared/contracts/briefing.ts";
import { GoogleConnectionRequired, type GoogleReader } from "./google.ts";

const maxPages = 3;
const pageSize = 100;
const defaultRetryDelayMs = 300;
const maxRetryDelayMs = 1_500;

type GoogleEvent = {
  id?: string;
  iCalUID?: string;
  summary?: string;
  status?: string;
  htmlLink?: string;
  transparency?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
};

type AgendaEvent = { event: CalendarEvent; key: string; busy: boolean };
type CalendarPage = { items?: GoogleEvent[]; nextPageToken?: string };
type CalendarError = { error?: { errors?: { reason?: string }[] } };

export function briefingDate(requestedAt: string, timeZone: string) {
  return Temporal.Instant.from(requestedAt).toZonedDateTimeISO(timeZone).toPlainDate().toString();
}

function sourceLink(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.port && !url.username && !url.password &&
      (url.hostname === "calendar.google.com" || url.hostname === "www.google.com") && url.pathname.startsWith("/calendar/")) {
      return url.href;
    }
  } catch {
    return;
  }
}

function agendaEvent(item: GoogleEvent, calendarId: string, date: string, min: string, max: string): AgendaEvent | undefined {
  if (typeof item.id !== "string" || item.status === "cancelled") return;
  const allDay = typeof item.start?.date === "string";
  const start = allDay ? item.start?.date : item.start?.dateTime;
  const end = allDay ? item.end?.date : item.end?.dateTime;
  if (typeof start !== "string" || typeof end !== "string") return;

  let bounds: { start: string; end: string };
  try {
    if (allDay) {
      const first = Temporal.PlainDate.from(start).toString();
      const last = Temporal.PlainDate.from(end).toString();
      if (first > date || last <= date) return;
      bounds = { start: first, end: last };
    } else {
      const first = Temporal.Instant.from(start);
      const last = Temporal.Instant.from(end);
      if (Temporal.Instant.compare(first, max) >= 0 || Temporal.Instant.compare(last, min) <= 0 ||
        Temporal.Instant.compare(first, last) >= 0) return;
      bounds = { start: new Date(first.epochMilliseconds).toISOString(), end: new Date(last.epochMilliseconds).toISOString() };
    }
  } catch {
    return;
  }
  const id = JSON.stringify([calendarId, item.id]);
  const url = sourceLink(item.htmlLink);
  return {
    event: { id, title: typeof item.summary === "string" && item.summary.trim() ? item.summary.trim().slice(0, 256) : "Busy",
      ...bounds, allDay, url },
    key: item.iCalUID ? JSON.stringify([item.iCalUID, bounds.start]) : id,
    busy: item.transparency !== "transparent" && !item.attendees?.some(({ self, responseStatus }) => self && responseStatus === "declined"),
  };
}

async function retryDelay(response: Response) {
  if (response.status === 403) {
    const failure = await response.json().catch(() => undefined) as CalendarError | undefined;
    const errors = failure?.error?.errors;
    if (!Array.isArray(errors) || !errors.some((error) =>
      error?.reason === "rateLimitExceeded" || error?.reason === "userRateLimitExceeded")) return;
  } else if (response.status !== 429 && response.status < 500) {
    return;
  }
  const retryAfter = response.headers.get("retry-after");
  if (!retryAfter) return defaultRetryDelayMs;
  if (/^\d+$/.test(retryAfter)) return Number(retryAfter) * 1_000;
  const date = Date.parse(retryAfter);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : defaultRetryDelayMs;
}

async function readCalendarPage(google: GoogleReader, url: URL, signal: AbortSignal): Promise<CalendarPage | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    const response = await google.get(url, signal);
    if (response.ok) return await response.json() as CalendarPage;
    const delay = attempt === 0 ? await retryDelay(response) : undefined;
    if (!response.bodyUsed) await response.body?.cancel();
    if (delay === undefined || delay > maxRetryDelayMs) return;
    await setTimeout(delay, undefined, { signal });
  }
}

async function readCalendar(google: GoogleReader, calendarId: string, timeZone: string, date: string,
  min: string, max: string, signal: AbortSignal) {
  const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
  url.search = new URLSearchParams({
    timeMin: min, timeMax: max, timeZone, singleEvents: "true", showDeleted: "false", maxResults: String(pageSize),
    fields: "nextPageToken,items(id,iCalUID,summary,status,htmlLink,transparency,start,end,attendees(self,responseStatus))",
  }).toString();
  const events: AgendaEvent[] = [];
  let status: CalendarCoverage["status"] = "unavailable";
  let reason: CalendarResult["reason"];
  try {
    for (let page = 0; page < maxPages; page++) {
      const result = await readCalendarPage(google, url, signal);
      if (!result || !Array.isArray(result.items ?? [])) break;
      for (const item of result.items ?? []) {
        const event = agendaEvent(item, calendarId, date, min, max);
        if (event) events.push(event);
      }
      status = "incomplete";
      if (!result.nextPageToken) {
        status = "available";
        break;
      }
      url.searchParams.set("pageToken", result.nextPageToken);
    }
  } catch (error) {
    if (error instanceof GoogleConnectionRequired) reason = error.reason;
  }
  return { coverage: { calendarId, status }, events, reason };
}

export async function collectAgenda(google: GoogleReader, preferences: CalendarPreferences, date: string,
  requestedAt: string, signal: AbortSignal): Promise<CalendarResult> {
  const { timeZone, calendarIds } = preferences;
  const day = Temporal.PlainDate.from(date);
  const min = day.toZonedDateTime(timeZone).toInstant().toString();
  const max = day.add({ days: 1 }).toZonedDateTime(timeZone).toInstant().toString();
  const calendars = await Promise.all(calendarIds.map((calendarId) =>
    readCalendar(google, calendarId, timeZone, date, min, max, signal)));
  const coverage = calendars.map((item) => item.coverage);
  const status = coverage.every((item) => item.status === "available") ? "available"
    : coverage.every((item) => item.status === "unavailable") ? "unavailable" : "partial";
  const reason = calendars.find((item) => item.reason)?.reason ?? (status === "unavailable" ? "unavailable" : undefined);

  const unique = new Map<string, AgendaEvent>();
  for (const item of calendars.flatMap((calendar) => calendar.events)) {
    const existing = unique.get(item.key);
    if (!existing || (!existing.event.url && item.event.url)) unique.set(item.key, item);
  }
  const agenda = [...unique.values()].sort((left, right) =>
    Number(right.event.allDay) - Number(left.event.allDay) || left.event.start.localeCompare(right.event.start));
  const timed = agenda.filter(({ event, busy }) => !event.allDay && busy).map(({ event }) => event);
  const conflicts = new Set<string>();
  let latestEnding: CalendarEvent | undefined;
  for (const event of timed) {
    if (latestEnding && event.start < latestEnding.end) {
      conflicts.add(latestEnding.id);
      conflicts.add(event.id);
    }
    if (!latestEnding || latestEnding.end < event.end) latestEnding = event;
  }

  return {
    status, reason, coverage, events: agenda.map(({ event }) => event),
    nextEventId: timed.find((event) => event.start >= requestedAt)?.id,
    conflictIds: [...conflicts],
  };
}
