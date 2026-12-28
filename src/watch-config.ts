import { Temporal } from "@js-temporal/polyfill";
import { orderedRoutineSchedule, routineConfigurationProperties, validRoutineSchedule, validTimeZone } from "./routine-config.ts";
import { maxRoutineSourceUrl, routineSourceUrl } from "../shared/contracts/routine-web.ts";
import { routineNameLimit, scheduleTimePattern } from "../shared/contracts/routine.ts";
import type { WatchConfiguration } from "../shared/contracts/watch.ts";
import { upcomingOccurrences } from "./routine-recurrence.ts";

const clockSchema = { type: "string", pattern: scheduleTimePattern };
const pullIdentifier = { type: "string", pattern: "^[A-Za-z0-9_.-]{1,100}$" };
const positiveId = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };

export const watchConfigurationSchema = {
  type: "object", additionalProperties: false,
  required: ["name", "source", "trigger", "schedule", "timeZone", "expiresAt", "destination"],
  properties: {
    name: routineConfigurationProperties.name,
    source: { oneOf: [
      { type: "object", additionalProperties: false, required: ["kind", "url"],
        properties: { kind: { type: "string", const: "web" }, url: { type: "string", maxLength: maxRoutineSourceUrl } } },
      { type: "object", additionalProperties: false, required: ["kind", "owner", "repo", "number"],
        properties: { kind: { type: "string", const: "github" }, owner: pullIdentifier, repo: pullIdentifier, number: positiveId } },
    ] },
    trigger: { type: "string", enum: ["version", "change", "checks-fail"] },
    schedule: routineConfigurationProperties.schedule,
    timeZone: routineConfigurationProperties.timeZone,
    quietHours: { type: "object", additionalProperties: false, required: ["start", "end"], properties: { start: clockSchema, end: clockSchema } },
    expiresAt: { type: "string", maxLength: 40 },
    destination: { oneOf: [
      { type: "object", additionalProperties: false, required: ["kind"], properties: { kind: { type: "string", const: "activity" } } },
      { type: "object", additionalProperties: false, required: ["kind", "conversationId"],
        properties: { kind: { type: "string", const: "conversation" }, conversationId: positiveId } },
    ] },
  },
};

export function normalizeWatchConfiguration(value: unknown): WatchConfiguration | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Partial<WatchConfiguration>;
  const name = typeof input.name === "string" && input.name.trim();
  const timeZone = typeof input.timeZone === "string" && input.timeZone.trim();
  if (!name || name.length > routineNameLimit || !timeZone || !validTimeZone(timeZone) || !validRoutineSchedule(input.schedule) ||
      !input.source || typeof input.expiresAt !== "string" || !input.destination) return;
  let expiresAt: string;
  try {
    expiresAt = new Date(Temporal.Instant.from(input.expiresAt).epochMilliseconds).toISOString();
  } catch { return; }

  const clock = new RegExp(scheduleTimePattern);
  const quiet = input.quietHours;
  if (quiet && (typeof quiet.start !== "string" || typeof quiet.end !== "string" ||
    !clock.test(quiet.start) || !clock.test(quiet.end) || quiet.start === quiet.end)) return;

  const { destination, source } = input;
  if (destination.kind !== "activity" && (destination.kind !== "conversation" ||
      !Number.isSafeInteger(destination.conversationId) || destination.conversationId < 1)) return;
  const base = {
    name, timeZone, schedule: orderedRoutineSchedule(input.schedule), expiresAt,
    ...(quiet && { quietHours: { start: quiet.start, end: quiet.end } }),
    destination: destination.kind === "activity" ? { kind: "activity" as const } : { kind: "conversation" as const, conversationId: destination.conversationId },
  };
  if (source.kind === "web") {
    const url = routineSourceUrl(source.url);
    if (!url || (input.trigger !== "version" && input.trigger !== "change")) return;
    return { ...base, trigger: input.trigger, source: { kind: "web", url } };
  }
  const segment = /^[A-Za-z0-9_.-]{1,100}$/;
  if (source.kind !== "github" || input.trigger !== "checks-fail" ||
      typeof source.owner !== "string" || !segment.test(source.owner) || /^\.+$/.test(source.owner) ||
      typeof source.repo !== "string" || !segment.test(source.repo) || /^\.+$/.test(source.repo) ||
      !Number.isSafeInteger(source.number) || source.number < 1) return;
  return { ...base, trigger: input.trigger, source: { kind: "github", owner: source.owner, repo: source.repo, number: source.number } };
}

export function afterQuietHours(config: WatchConfiguration, occurrence: string) {
  const instant = Temporal.Instant.from(occurrence);
  const quiet = config.quietHours;
  if (!quiet) return instant;
  const local = instant.toZonedDateTimeISO(config.timeZone);
  const time = local.toPlainTime().toString({ smallestUnit: "minute" });
  const wraps = quiet.start > quiet.end;
  if (wraps ? time < quiet.start && time >= quiet.end : time < quiet.start || time >= quiet.end) return instant;
  const day = wraps && time >= quiet.start ? local.toPlainDate().add({ days: 1 }) : local.toPlainDate();
  return day.toPlainDateTime(quiet.end).toZonedDateTime(config.timeZone, { disambiguation: "later" }).toInstant();
}

export function nextWatchOccurrence(config: WatchConfiguration, after: Date) {
  const prior = new Date(after.getTime() - (config.quietHours ? 2 * 86_400_000 : 0));
  const upcoming = upcomingOccurrences(config.schedule, config.timeZone, prior, config.quietHours ? 4 : 1);
  for (const occurrence of upcoming) {
    const due = afterQuietHours(config, occurrence).epochMilliseconds;
    if (due > after.getTime() && due < Date.parse(config.expiresAt)) return new Date(due).toISOString();
  }
  return null;
}
