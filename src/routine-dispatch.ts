import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { morningBriefingId } from "../shared/contracts/routine.ts";

export type RoutineWake = { revision: number; dueAt: string; routineId?: string };
export function sameRoutineWake(left: RoutineWake | null, right: RoutineWake) {
  return left?.dueAt === right.dueAt && left.revision === right.revision &&
    (left.routineId ?? morningBriefingId) === (right.routineId ?? morningBriefingId);
}
export type BriefingDispatch = {
  requestId: string;
  conversationId: number;
  scheduledAt: string;
  timeZone: string;
};

export function hostTransaction<T>(database: DatabaseSync, change: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = change();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function dispatchId(routineId: string, scheduledAt: string) {
  const bytes = createHash("sha256").update(`${routineId}:${scheduledAt}`).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function openRoutineDispatches(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS routine_dispatches (
      routine_id TEXT NOT NULL,
      scheduled_at TEXT NOT NULL,
      request_id TEXT NOT NULL UNIQUE,
      conversation_id INTEGER NOT NULL,
      time_zone TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'skipped')),
      reason TEXT,
      PRIMARY KEY (routine_id, scheduled_at)
    );
    CREATE INDEX IF NOT EXISTS routine_dispatches_pending ON routine_dispatches (routine_id, scheduled_at DESC)
      WHERE status = 'pending'
  `);
  const insert = database.prepare(`
    INSERT INTO routine_dispatches (routine_id, scheduled_at, request_id, conversation_id, time_zone, status)
    VALUES (?, ?, ?, ?, ?, 'pending') ON CONFLICT (routine_id, scheduled_at) DO NOTHING
  `);
  const acknowledgeStarted = database.prepare(`
    UPDATE routine_dispatches SET status = 'delivered'
    WHERE routine_id = ? AND status = 'pending'
      AND EXISTS (SELECT 1 FROM briefing_runs WHERE briefing_runs.request_id = routine_dispatches.request_id)
  `);
  const pending = database.prepare(`
    SELECT request_id AS requestId, conversation_id AS conversationId, scheduled_at AS scheduledAt, time_zone AS timeZone
    FROM routine_dispatches WHERE routine_id = ? AND status = 'pending' AND scheduled_at <= ? ORDER BY scheduled_at DESC LIMIT 1
  `);
  const skipOlder = database.prepare(`
    UPDATE routine_dispatches SET status = 'skipped', reason = ?
    WHERE routine_id = ? AND status = 'pending' AND scheduled_at < ?
  `);
  const skipPending = database.prepare(`
    UPDATE routine_dispatches SET status = 'skipped', reason = ? WHERE routine_id = ? AND status = 'pending'
  `);
  const acknowledge = database.prepare(`
    UPDATE routine_dispatches SET status = 'delivered' WHERE request_id = ? AND status = 'pending'
      AND EXISTS (SELECT 1 FROM briefing_runs WHERE briefing_runs.request_id = routine_dispatches.request_id)
  `);

  return {
    enqueue(routineId: string, dueAt: string, conversationId: number, timeZone: string) {
      const scheduledAt = new Date(dueAt).toISOString();
      insert.run(routineId, scheduledAt, dispatchId(routineId, scheduledAt), conversationId, timeZone);
    },
    acknowledge(requestId: string) {
      acknowledge.run(requestId);
    },
    discardPending(routineId: string, reason: string) {
      acknowledgeStarted.run(routineId);
      skipPending.run(reason, routineId);
    },
    newest(routineId: string, now: string, cutoff: string): BriefingDispatch | undefined {
      acknowledgeStarted.run(routineId);
      skipOlder.run("Outside catch-up window", routineId, cutoff);
      const newest = pending.get(routineId, now) as BriefingDispatch | undefined;
      if (newest) skipOlder.run("A newer briefing was due", routineId, newest.scheduledAt);
      return newest;
    },
  };
}
