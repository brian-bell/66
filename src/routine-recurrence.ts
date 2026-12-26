import { Temporal } from "@js-temporal/polyfill";
import type { Schedule } from "../shared/contracts/routine.ts";

export function upcomingOccurrences(schedule: Schedule, timeZone: string, after: Date, count: number): string[] {
  if (!schedule.weekdays.length || schedule.weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
    throw new RangeError("Schedule requires ISO weekdays from 1 to 7");
  }
  const cutoff = Temporal.Instant.from(after.toISOString());
  const time = Temporal.PlainTime.from(schedule.localTime);
  const days = new Set(schedule.weekdays);
  const occurrences: string[] = [];
  let last = cutoff;

  for (let date = cutoff.toZonedDateTimeISO(timeZone).toPlainDate(); occurrences.length < count; date = date.add({ days: 1 })) {
    if (!days.has(date.dayOfWeek)) continue;
    const local = date.toPlainDateTime(time);
    const earlier = local.toZonedDateTime(timeZone, { disambiguation: "earlier" });
    const occurrence = earlier.toPlainDateTime().equals(local) ? earlier : earlier.getTimeZoneTransition("next");
    if (!occurrence) throw new Error("No time zone transition for skipped local time");
    const instant = occurrence.toInstant();
    if (Temporal.Instant.compare(instant, last) <= 0) continue;
    occurrences.push(instant.toString());
    last = instant;
  }
  return occurrences;
}
