export function occurrenceLabel(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone,
  }).format(new Date(instant));
}
