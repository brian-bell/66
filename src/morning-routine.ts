import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BriefingActivity } from "../shared/contracts/activity.ts";
import type { RoutineWebSource } from "../shared/contracts/routine-web.ts";
import { briefingSourceIds, defaultBriefingSchedule, morningBriefingId, morningBriefingName,
  type CreateRoutine, type BriefingRoutine, type RoutineDraft, type RoutineSources, type Schedule, type SchedulePreview,
  type VerifiedRoutineConfiguration } from "../shared/contracts/routine.ts";
import { hostTransaction, openRoutineDispatches, sameRoutineWake, type RoutineWake } from "./routine-dispatch.ts";
import { upcomingOccurrences } from "./routine-recurrence.ts";

type SavedRoutine = Omit<BriefingRoutine, "recentRuns">;
const previewCount = 3;
const earliestDateMs = -8.64e15;

export class RoutineConflict extends Error {}

export function openRoutines(database: DatabaseSync, sources: () => RoutineSources, now: () => Date,
  recentRuns: (id: string, conversationId: number | null) => BriefingActivity[], dispatches: ReturnType<typeof openRoutineDispatches>) {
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
  database.exec("CREATE TABLE IF NOT EXISTS routines (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
  database.exec("CREATE INDEX IF NOT EXISTS routines_by_status ON routines (json_extract(value, '$.status'))");
  const statusSchedules = database.prepare(`SELECT id, json_extract(value, '$.nextAt') AS next_at
    FROM routines WHERE json_extract(value, '$.status') = 'enabled'`);
  const pausedSchedule = database.prepare("SELECT 1 FROM routines WHERE json_extract(value, '$.status') = 'paused' LIMIT 1");
  const read = database.prepare("SELECT value FROM routines WHERE id = ?");
  const thread = database.prepare("SELECT conversation_id FROM briefing_thread WHERE singleton = 1");
  const ids = database.prepare("SELECT id FROM routines ORDER BY rowid");
  const enabled = database.prepare("SELECT id FROM routines WHERE json_extract(value, '$.status') = 'enabled' ORDER BY id");
  const write = database.prepare(`
    INSERT INTO routines (id, value) VALUES (?, ?)
    ON CONFLICT (id) DO UPDATE SET value = excluded.value
  `);

  function readRoutine(id: string): SavedRoutine | undefined {
    const value = read.get(id)?.value;
    return value ? JSON.parse(String(value)) as SavedRoutine : undefined;
  }

  function migrateMorningBriefing() {
    if (readRoutine(morningBriefingId)) return;
    const hasLegacy = database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'morning_routine'").get();
    const value = hasLegacy && database.prepare("SELECT value FROM morning_routine WHERE singleton = 1").get()?.value;
    const legacy = value ? JSON.parse(String(value)) as SavedRoutine : undefined;
    const conversation = thread.get()?.conversation_id;
    write.run(morningBriefingId, JSON.stringify({
      schedule: defaultBriefingSchedule, timeZone: sources().calendar.timeZone,
      status: "off", revision: 0, nextAt: null,
      ...legacy,
      conversationId: conversation == null ? legacy?.conversationId ?? null : Number(conversation),
      id: morningBriefingId, name: morningBriefingName, sourceIds: [...briefingSourceIds],
    } satisfies SavedRoutine));
  }

  hostTransaction(database, migrateMorningBriefing);

  function buildPreview({ schedule, sourceIds, timeZone, webSources }: Pick<VerifiedRoutineConfiguration, "schedule" | "sourceIds" | "timeZone" | "webSources">,
    identity: [string, number, string?]): SchedulePreview {
    const current = sources();
    const upcoming = upcomingOccurrences(schedule, timeZone, now(), previewCount);
    const connected = (status: string) => status === "connected" || status === "reconnect";
    const ready = {
      calendar: connected(current.calendar.google),
      gmail: connected(current.gmail.google),
      github: current.github.credentials === "configured" && Boolean(current.github.login),
    };
    const canEnable = sourceIds.some((source) => ready[source]) ||
      Boolean(webSources?.some((source) => source.verification?.status === "readable"));
    const version = createHash("sha256")
      .update(JSON.stringify([...identity, schedule, timeZone, sourceIds.map((source) => current[source]),
        webSources?.map(({ url, verification }) => [url, verification?.status]), upcoming[0]]))
      .digest("hex");
    return { timeZone, upcoming, sources: current, canEnable, version };
  }

  function forId(id: string) {
    if (!readRoutine(id)) return;
    const isMorning = id === morningBriefingId;

    function saved() {
      const routine = readRoutine(id)!;
      if (!isMorning) return routine;
      const conversation = thread.get()?.conversation_id;
      return {
        ...routine,
        timeZone: routine.revision === 0 ? sources().calendar.timeZone : routine.timeZone,
        conversationId: conversation == null ? routine.conversationId : Number(conversation),
      };
    }

    function get(): BriefingRoutine {
      const routine = saved();
      return { ...routine, recentRuns: recentRuns(id, routine.conversationId) };
    }

    function preview(schedule: Schedule): SchedulePreview {
      const { revision, sourceIds, timeZone, webSources } = saved();
      return buildPreview({ schedule, sourceIds, timeZone, webSources }, [id, revision]);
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
      return routine.status === "enabled" && routine.nextAt ? { routineId: id, revision: routine.revision, dueAt: routine.nextAt } : null;
    }

    return {
      configuration: saved,
      wake: () => nextWake(saved()),
      attachConversation(conversationId: number) {
        hostTransaction(database, () => {
          const previous = saved();
          if (readRoutine(id)?.conversationId === conversationId) return;
          if (previous.conversationId !== null && previous.conversationId !== conversationId) throw new RoutineConflict("The routine already has a conversation.");
          write.run(id, JSON.stringify({ ...previous, conversationId }));
        });
      },
      updateWebChecks(checks: RoutineWebSource[]) {
        hostTransaction(database, () => {
          const previous = saved();
          if (!previous.webSources?.length) return;
          const webSources = previous.webSources.map((source) => {
            const checked = checks.find(({ url }) => url === source.url);
            return checked?.verification && (!source.verification || checked.verification.checkedAt > source.verification.checkedAt)
              ? checked : source;
          });
          write.run(id, JSON.stringify({ ...previous, webSources }));
        });
      },
      claimDue(catchUpMs: number, expected?: RoutineWake) {
        return hostTransaction(database, () => {
          const previous = saved();
          const wake = nextWake(previous);
          if (expected && !sameRoutineWake(wake, expected)) return;
          if (!wake || previous.conversationId === null) return { wake: null };

          const time = now().getTime();
          let due = wake.dueAt;
          while (Date.parse(due) <= time) {
            dispatches.enqueue(id, due, previous.conversationId, previous.timeZone);
            due = upcomingOccurrences(previous.schedule, previous.timeZone, new Date(due), 1)[0]!;
          }
          const next = due === wake.dueAt ? previous : { ...previous, nextAt: due };
          if (next !== previous) write.run(id, JSON.stringify(next));
          const cutoff = new Date(Math.max(earliestDateMs, time - catchUpMs)).toISOString();
          return { wake: nextWake(next), dispatch: dispatches.newest(id, new Date(time).toISOString(), cutoff) };
        });
      },
      get,
      preview,
      save(schedule: Schedule, version: string, enabling: boolean) {
        hostTransaction(database, () => {
          const current = confirmed(schedule, version, enabling);
          const previous = saved();
          const status = enabling ? "enabled" : previous.status;
          write.run(id, JSON.stringify({
            ...previous, schedule, status, timeZone: current.timeZone, revision: previous.revision + 1,
            nextAt: status === "enabled" ? current.upcoming[0]! : null,
          } satisfies SavedRoutine));
          dispatches.discardPending(id, "Schedule changed");
        });
        return get();
      },
      pause(revision: number) {
        hostTransaction(database, () => {
          const previous = saved();
          if (previous.revision !== revision || previous.status !== "enabled") {
            throw new RoutineConflict("The schedule changed. Review its current state.");
          }
          write.run(id, JSON.stringify({ ...previous, status: "paused", revision: revision + 1, nextAt: null } satisfies SavedRoutine));
          dispatches.discardPending(id, "Routine paused");
        });
        return get();
      },
      updateTimeZone(timeZone: string) {
        const previous = saved();
        if (previous.revision === 0 || timeZone === previous.timeZone) return;
        const nextAt = previous.status === "enabled" ? upcomingOccurrences(previous.schedule, timeZone, now(), 1)[0]! : null;
        write.run(id, JSON.stringify({ ...previous, timeZone, nextAt, revision: previous.revision + 1 } satisfies SavedRoutine));
        dispatches.discardPending(id, "Schedule changed");
      },
    };
  }

  function previewDraft(draft: RoutineDraft, identity: string, revision: number) {
    return buildPreview(draft, [identity, revision, JSON.stringify([draft.name, draft.instructions])]);
  }

  function confirmDraft(draft: RoutineDraft, id: string, revision: number, version: string, enable: boolean) {
    const preview = previewDraft(draft, id, revision);
    if (preview.version !== version) throw new RoutineConflict("The preview changed. Review the updated schedule and sources.");
    if (enable && !preview.canEnable) throw new RoutineConflict("The routine needs a readable web source or a connected integration.");
    return preview;
  }

  function createRoutine(id: string, configuration: VerifiedRoutineConfiguration, nextOccurrence: () => string | null) {
    hostTransaction(database, () => {
      if (readRoutine(id)) return;
      const nextAt = nextOccurrence();
      write.run(id, JSON.stringify({
        ...configuration, id, status: nextAt ? "enabled" : "paused", revision: 1, conversationId: null, nextAt,
      } satisfies SavedRoutine));
    });
    return forId(id)!.get();
  }

  return {
    forId,
    previewDraft,
    createFromDraft(id: string, draft: RoutineDraft, revision: number, version: string, enable: boolean) {
      const { type, ...configuration } = draft;
      return createRoutine(id, configuration, () => {
        const preview = confirmDraft(draft, id, revision, version, enable);
        return enable ? preview.upcoming[0]! : null;
      });
    },
    statusSchedules: () => statusSchedules.iterate(),
    hasPausedSchedule: () => Boolean(pausedSchedule.get()),
    enabledIds: () => enabled.all().map(({ id }) => String(id)),
    isEnabledConversation: (conversationId: number) => enabled.all().some(({ id }) =>
      forId(String(id))?.configuration().conversationId === conversationId),
    list: () => ids.all().map(({ id }) => forId(String(id))!.get()),
    create({ requestId: id, ...configuration }: CreateRoutine) {
      return createRoutine(id, configuration, () => null);
    },
  };
}
