import { Temporal } from "@js-temporal/polyfill";
import { briefingSourceIds, routineNameLimit, scheduleTimePattern, type RoutineConfiguration, type Schedule } from "../shared/contracts/routine.ts";
import { maxRoutineInstructions, maxRoutineSourceUrl, maxRoutineWebSources, routineSourceUrl } from "../shared/contracts/routine-web.ts";

export const routineScheduleSchema = {
  type: "object", additionalProperties: false, required: ["weekdays", "localTime"],
  properties: {
    weekdays: { type: "array", minItems: 1, maxItems: 7, uniqueItems: true,
      items: { type: "integer", minimum: 1, maximum: 7 } },
    localTime: { type: "string", pattern: scheduleTimePattern },
  },
};

export const routineConfigurationProperties = {
  name: { type: "string", minLength: 1, maxLength: routineNameLimit },
  timeZone: { type: "string", maxLength: 100 },
  schedule: routineScheduleSchema,
  instructions: { type: "string", maxLength: maxRoutineInstructions },
  webSources: { type: "array", maxItems: maxRoutineWebSources, items: {
    type: "object", additionalProperties: false, required: ["url"], properties: { url: { type: "string", maxLength: maxRoutineSourceUrl } },
  } },
  sourceIds: { type: "array", uniqueItems: true, items: { type: "string", enum: briefingSourceIds } },
};

export function orderedRoutineSchedule(schedule: Schedule): Schedule {
  return { localTime: schedule.localTime, weekdays: [...schedule.weekdays].sort((a, b) => a - b) };
}

export function validTimeZone(zone: string) {
  if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,99}$/.test(zone)) return false;
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(zone);
    return true;
  } catch {
    return false;
  }
}

export function validRoutineSchedule(schedule: Schedule | undefined): schedule is Schedule {
  return Boolean(schedule && typeof schedule.localTime === "string" && new RegExp(scheduleTimePattern).test(schedule.localTime) &&
    Array.isArray(schedule.weekdays) && schedule.weekdays.length &&
    schedule.weekdays.every((day) => Number.isInteger(day) && day >= 1 && day <= 7) &&
    new Set(schedule.weekdays).size === schedule.weekdays.length);
}

export function normalizeRoutineConfiguration(input: unknown, defaultTimeZone?: string): RoutineConfiguration | undefined {
  if (!input || typeof input !== "object") return;
  const { name, timeZone, schedule, sourceIds, instructions, webSources = [] } = input as Partial<RoutineConfiguration>;
  const zone = typeof timeZone === "string" ? timeZone.trim() : timeZone === undefined ? defaultTimeZone : undefined;
  if (typeof name !== "string" || !name.trim() || name.length > routineNameLimit ||
    !zone || !validTimeZone(zone) || !validRoutineSchedule(schedule) || !Array.isArray(sourceIds) || sourceIds.some((source) => !briefingSourceIds.includes(source)) || new Set(sourceIds).size !== sourceIds.length ||
    (instructions !== undefined && (typeof instructions !== "string" || instructions.length > maxRoutineInstructions)) ||
    !Array.isArray(webSources) || webSources.length > maxRoutineWebSources || (!sourceIds.length && !webSources.length)) return;
  const urls = webSources.map((source) => routineSourceUrl(source?.url));
  if (urls.some((url) => !url) || new Set(urls).size !== urls.length) return;
  return {
    name: name.trim(),
    timeZone: zone,
    schedule: orderedRoutineSchedule(schedule),
    sourceIds: briefingSourceIds.filter((source) => sourceIds.includes(source)),
    ...(instructions?.trim() && { instructions: instructions.trim() }),
    ...(urls.length > 0 && { webSources: urls.map((url) => ({ url: url! })) }),
  };
}
