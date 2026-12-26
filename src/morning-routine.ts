import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BriefingActivity } from "../shared/contracts/activity.ts";
import type { MorningRoutine, RoutineSources, Schedule, SchedulePreview } from "../shared/contracts/routine.ts";
import { hostTransaction, openRoutineDispatches, type RoutineWake } from "./routine-dispatch.ts";
import { upcomingOccurrences } from "./routine-recurrence.ts";

type SavedRoutine = Omit<MorningRoutine, "recentRuns">;
const defaultSchedule: Schedule = { weekdays: [1, 2, 3, 4, 5], localTime: "08:00" };
const previewCount = 3;
const earliestDateMs = -8.64e15;

export class RoutineConflict extends Error {}

export function openMorningRoutine(database: DatabaseSync, sources: () => RoutineSources, now: () => Date,
  recentRuns: () => BriefingActivity[], dispatches: ReturnType<typeof openRoutineDispatches>) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS briefing_thread (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      conversation_id INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS morning_routine (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      value TEXT NOT NULL
    )
  `);
  const read = database.prepare("SELECT value FROM morning_routine WHERE singleton = 1");
  const thread = database.prepare("SELECT conversation_id FROM briefing_thread WHERE singleton = 1");
  const write = database.prepare(`
    INSERT INTO morning_routine (singleton, value) VALUES (1, ?)
    ON CONFLICT (singleton) DO UPDATE SET value = excluded.value
  `);

  function saved(): SavedRoutine {
    const row = read.get();
    if (row) return JSON.parse(String(row.value)) as SavedRoutine;
    return {
      schedule: defaultSchedule, timeZone: sources().calendar.timeZone, status: "off",
      revision: 0, conversationId: null, nextAt: null,
    };
  }

  function get(): MorningRoutine {
    const routine = saved();
    const conversation = thread.get();
    return {
      ...routine,
      conversationId: conversation ? Number(conversation.conversation_id) : routine.conversationId,
      recentRuns: recentRuns(),
    };
  }

  function preview(schedule: Schedule): SchedulePreview {
    const current = sources();
    const timeZone = current.calendar.timeZone;
    const upcoming = upcomingOccurrences(schedule, timeZone, now(), previewCount);
    const connected = (status: string) => status === "connected" || status === "reconnect";
    const canEnable = connected(current.calendar.google) || connected(current.gmail.google) ||
      (current.github.credentials === "configured" && Boolean(current.github.login));
    const version = createHash("sha256")
      .update(JSON.stringify([saved().revision, schedule, current, upcoming[0]]))
      .digest("hex");
    return { timeZone, upcoming, sources: current, canEnable, version };
  }

  function confirmed(schedule: Schedule, version: string, enabling: boolean) {
    const previous = saved();
    if (enabling && (!previous.revision || previous.schedule.localTime !== schedule.localTime ||
      previous.schedule.weekdays.join(",") !== schedule.weekdays.join(","))) {
      throw new RoutineConflict("Save the schedule before enabling it.");
    }
    const current = preview(schedule);
    if (current.version !== version) throw new RoutineConflict("The schedule or connections changed. Review the updated preview.");
    if (enabling && !current.canEnable) throw new RoutineConflict("Set up a briefing source before enabling the schedule.");
    return current;
  }

  function nextWake(routine: SavedRoutine): RoutineWake | null {
    return routine.status === "enabled" && routine.nextAt ? { revision: routine.revision, dueAt: routine.nextAt } : null;
  }

  return {
    claimDue(catchUpMs: number, expected?: RoutineWake) {
      return hostTransaction(database, () => {
        const previous = saved();
        const wake = nextWake(previous);
        if (expected && (wake?.revision !== expected.revision || wake.dueAt !== expected.dueAt)) return;
        if (!wake || previous.conversationId === null) return { wake: null };

        const time = now().getTime();
        let due = wake.dueAt;
        while (Date.parse(due) <= time) {
          dispatches.enqueue(due, previous.conversationId, previous.timeZone);
          due = upcomingOccurrences(previous.schedule, previous.timeZone, new Date(due), 1)[0]!;
        }
        const next = due === wake.dueAt ? previous : { ...previous, nextAt: due };
        if (next !== previous) write.run(JSON.stringify(next));
        const cutoff = new Date(Math.max(earliestDateMs, time - catchUpMs)).toISOString();
        return { wake: nextWake(next), dispatch: dispatches.newest(new Date(time).toISOString(), cutoff) };
      });
    },
    get,
    preview,
    async save(schedule: Schedule, version: string, enabling: boolean, resolveThread: () => Promise<number>) {
      if (enabling) confirmed(schedule, version, true);
      const conversationId = enabling ? await resolveThread() : saved().conversationId;
      hostTransaction(database, () => {
        const current = confirmed(schedule, version, enabling);
        const previous = saved();
        const status = enabling ? "enabled" : previous.status;
        write.run(JSON.stringify({
          schedule, conversationId, status, timeZone: current.timeZone, revision: previous.revision + 1,
          nextAt: status === "enabled" ? current.upcoming[0]! : null,
        } satisfies SavedRoutine));
        dispatches.discardPending("Schedule changed");
      });
      return get();
    },
    pause(revision: number) {
      hostTransaction(database, () => {
        const previous = saved();
        if (previous.revision !== revision || previous.status !== "enabled") {
          throw new RoutineConflict("The schedule changed. Review its current state.");
        }
        write.run(JSON.stringify({ ...previous, status: "paused", revision: revision + 1, nextAt: null } satisfies SavedRoutine));
        dispatches.discardPending("Routine paused");
      });
      return get();
    },
    updateTimeZone(timeZone: string) {
      const previous = saved();
      if (previous.revision === 0 || timeZone === previous.timeZone) return;
      const nextAt = previous.status === "enabled" ? upcomingOccurrences(previous.schedule, timeZone, now(), 1)[0]! : null;
      write.run(JSON.stringify({ ...previous, timeZone, nextAt, revision: previous.revision + 1 } satisfies SavedRoutine));
      dispatches.discardPending("Schedule changed");
    },
  };
}
