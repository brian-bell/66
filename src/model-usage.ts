import { statusRow } from "./status.ts";
import { DatabaseSync } from "node:sqlite";
import { Temporal } from "@js-temporal/polyfill";
import { usagePeriods, type ModelUsage, type UsagePeriod, type UsagePurpose, type UsageTotals } from "../shared/contracts/model-usage.ts";

export const hourMs = 3_600_000;
export const logLifetimeMs = 7 * 24 * hourMs;
const logRetryMs = 60_000;

export type ReportedTokens = { input: number; cached: number; cacheWrite: number; output: number; reasoning: number | null };
export type Outcome = "complete" | "cut-off" | "error";
export type GatewayLog = { input: number | null; output: number | null; usd: number | null; step: number | null; model: string | null };
export type InvoiceLine = { from: number; to: number; amountCents: number; quantity: number; model: string | null };
export type Invoice = { from: number; to: number; lines: InvoiceLine[] };

type Range = { from: number; to: number };
const instant = (ms: number) => new Date(ms).toISOString();

export function usageRange(query: { period?: string; from?: string; to?: string }, now: number, timeZone: string): Range | undefined {
  if (query.from !== undefined || query.to !== undefined) {
    if (query.from === undefined || query.to === undefined || query.period !== undefined) return;
    try {
      const from = Temporal.Instant.from(query.from).epochMilliseconds;
      const to = Temporal.Instant.from(query.to).epochMilliseconds;
      if (from < to) return { from, to };
    } catch {
      return;
    }
    return;
  }
  const period = query.period ?? "30d";
  if (!Object.hasOwn(usagePeriods, period)) return;
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone).toPlainDate();
  const month = today.with({ day: 1 });
  const start = (date: Temporal.PlainDate) => date.toZonedDateTime(timeZone).epochMilliseconds;
  switch (period as UsagePeriod) {
    case "today": return { from: start(today), to: now };
    case "7d": return { from: start(today.subtract({ days: 6 })), to: now };
    case "30d": return { from: start(today.subtract({ days: 29 })), to: now };
    case "90d": return { from: start(today.subtract({ days: 89 })), to: now };
    case "this-month": return { from: start(month), to: now };
    case "last-month": return { from: start(month.subtract({ months: 1 })), to: start(month) };
  }
}

const aggregates = `COUNT(*) AS requests,
  COUNT(*) FILTER (WHERE outcome = 'cut-off') AS cutOff, COUNT(*) FILTER (WHERE outcome = 'error') AS errors,
  SUM(estimated_usd) AS estimatedUsd, COUNT(estimated_usd) AS estimatedRequests,
  SUM(CASE WHEN outcome IN ('complete', 'error') THEN COALESCE(input, log_input) END) AS input,
  SUM(CASE WHEN outcome IN ('complete', 'error') THEN COALESCE(output, log_output) END) AS output,
  SUM(cached) AS cached, SUM(cache_write) AS cacheWrite, SUM(reasoning) AS reasoning,
  COUNT(*) FILTER (WHERE outcome IN ('complete', 'error') AND COALESCE(input, log_input) IS NOT NULL
    AND COALESCE(output, log_output) IS NOT NULL) AS requestsWithTokens`;

export function openModelUsage(path: string, now = Date.now) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS model_usage_state (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), tracking_since INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS model_usage_requests (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, purpose TEXT NOT NULL, requested_model TEXT NOT NULL,
      answering_model TEXT, input INTEGER, cached INTEGER, cache_write INTEGER, output INTEGER, reasoning INTEGER,
      outcome TEXT NOT NULL, log_id TEXT UNIQUE, log_input INTEGER, log_output INTEGER, estimated_usd REAL,
      log_step INTEGER, next_log_read INTEGER
    );
    CREATE INDEX IF NOT EXISTS model_usage_requests_by_time ON model_usage_requests (at);
    CREATE INDEX IF NOT EXISTS model_usage_status ON model_usage_requests (requested_model, at DESC, id DESC)
      WHERE outcome IN ('complete', 'cut-off', 'error');
    CREATE INDEX IF NOT EXISTS model_usage_pending_logs ON model_usage_requests (next_log_read) WHERE next_log_read IS NOT NULL;
    CREATE TABLE IF NOT EXISTS model_usage_hours (hour INTEGER PRIMARY KEY, usd REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS model_usage_invoices (
      day TEXT PRIMARY KEY, captured_at INTEGER NOT NULL, period_from INTEGER NOT NULL, period_to INTEGER NOT NULL, lines TEXT NOT NULL
    );
  `);
  db.prepare("INSERT OR IGNORE INTO model_usage_state VALUES (1, ?)").run(now());
  const trackingSince = Number(db.prepare("SELECT tracking_since FROM model_usage_state").get()!.tracking_since);
  const begin = db.prepare("INSERT INTO model_usage_requests (at, purpose, requested_model, outcome) VALUES (?, ?, ?, 'pending')");
  const attach = db.prepare(`UPDATE OR IGNORE model_usage_requests SET log_id = ?,
    next_log_read = CASE WHEN outcome <> 'pending' THEN ? END WHERE id = ?`);
  const remove = db.prepare("DELETE FROM model_usage_requests WHERE id = ?");
  const finish = db.prepare(`UPDATE model_usage_requests SET outcome = ?, answering_model = ?, input = ?, cached = ?,
    cache_write = ?, output = ?, reasoning = ?, next_log_read = CASE WHEN log_id IS NOT NULL THEN ? END WHERE id = ?`);
  const pending = db.prepare(`SELECT id, log_id FROM model_usage_requests WHERE next_log_read <= ? AND at >= ?
    ORDER BY next_log_read, id LIMIT 100`);
  const retry = db.prepare("UPDATE model_usage_requests SET next_log_read = ? WHERE id = ?");
  const updateLog = db.prepare(`UPDATE model_usage_requests SET log_input = ?, log_output = ?, estimated_usd = ?,
    log_step = ?, answering_model = COALESCE(answering_model, ?), next_log_read = NULL WHERE id = ?`);
  const hour = db.prepare("INSERT INTO model_usage_hours VALUES (?, ?) ON CONFLICT (hour) DO UPDATE SET usd = excluded.usd");
  const saveInvoice = db.prepare(`INSERT INTO model_usage_invoices VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (day) DO UPDATE SET captured_at = excluded.captured_at, period_from = excluded.period_from,
    period_to = excluded.period_to, lines = excluded.lines`);
  const invoiceExists = db.prepare("SELECT 1 FROM model_usage_invoices WHERE day = ?");
  const invoiceRows = db.prepare(`SELECT captured_at, period_from, period_to, lines FROM model_usage_invoices
    WHERE captured_at BETWEEN ? AND ? ORDER BY captured_at`);
  const inRange = "FROM model_usage_requests WHERE at >= ? AND at < ?";
  const totals = db.prepare(`SELECT ${aggregates} ${inRange}`);
  const models = db.prepare(`SELECT COALESCE(answering_model, requested_model) AS model, ${aggregates} ${inRange}
    GROUP BY model ORDER BY requests DESC, model`);
  const purposes = db.prepare(`SELECT purpose, ${aggregates} ${inRange} GROUP BY purpose ORDER BY requests DESC, purpose`);
  const actual = db.prepare("SELECT SUM(usd) AS usd, COUNT(*) AS hoursReported FROM model_usage_hours WHERE hour >= ? AND hour < ?");

  function invoiceModels(from: number, to: number): ModelUsage["actual"]["invoiceModels"] {
    const rows = invoiceRows.all(from, to);
    const deltas = new Map<string, number>();
    let covered = 0;
    let previous: { from: number; at: number; amounts: Map<string, number> } | undefined;
    for (const row of rows) {
      const lines: InvoiceLine[] = JSON.parse(String(row.lines));
      if (lines.some(({ model }) => !model)) {
        previous = undefined;
        continue;
      }
      const amounts = new Map<string, number>();
      for (const { model, amountCents } of lines) {
        if (model) amounts.set(model, (amounts.get(model) ?? 0) + amountCents);
      }
      const at = Number(row.captured_at);
      const billingPeriodStart = Number(row.period_from);
      if (previous?.from === billingPeriodStart) {
        for (const model of new Set([...previous.amounts.keys(), ...amounts.keys()])) {
          deltas.set(model, (deltas.get(model) ?? 0) + (amounts.get(model) ?? 0) - (previous.amounts.get(model) ?? 0));
        }
        covered += at - previous.at;
      }
      previous = { from: billingPeriodStart, at, amounts };
    }
    return deltas.size ? {
      models: Array.from(deltas, ([model, cents]) => ({ model, usd: cents / 100 })), partial: covered < to - from,
    } : null;
  }

  const latestTerminal = db.prepare(`SELECT at, outcome FROM model_usage_requests
    WHERE requested_model = ? AND outcome IN ('complete', 'cut-off', 'error') ORDER BY at DESC, id DESC LIMIT 1`);
  return {
    trackingSince,
    status(model: string) {
      const row = latestTerminal.get(model);
      if (!row) return statusRow("no_recent_evidence", "no_runs");
      const at = Number(row.at);
      if (row.outcome === "complete") return statusRow("success", "request_completed", at);
      if (row.outcome === "error") return statusRow("failed", "request_failed", at);
      return statusRow("stopped", "request_cut_off", at);
    },
    recoverInterrupted() {
      db.prepare(`UPDATE model_usage_requests SET outcome = 'cut-off', next_log_read =
        CASE WHEN log_id IS NOT NULL THEN ? END WHERE outcome = 'pending'`).run(now());
    },
    begin(purpose: UsagePurpose, model: string) { return Number(begin.run(now(), purpose, model).lastInsertRowid); },
    attach(id: number, logId: string) {
      if (attach.run(logId, now(), id).changes !== 0) return true;
      remove.run(id);
      return false;
    },
    finish(id: number, outcome: Outcome, model: string | null, tokens?: ReportedTokens) {
      finish.run(outcome, model, tokens?.input ?? null, tokens?.cached ?? null, tokens?.cacheWrite ?? null,
        tokens?.output ?? null, tokens?.reasoning ?? null, now(), id);
    },
    pendingLogs() { const at = now(); return pending.all(at, at - logLifetimeMs) as { id: number; log_id: string }[]; },
    retryLog(id: number) { retry.run(now() + logRetryMs, id); },
    saveLog(id: number, log: GatewayLog) { updateLog.run(log.input, log.output, log.usd, log.step, log.model, id); },
    saveHours(buckets: { hour: number; usd: number }[]) {
      db.exec("BEGIN");
      try {
        for (const bucket of buckets) if (bucket.hour >= trackingSince) hour.run(bucket.hour, bucket.usd);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    hasInvoice(day: string) { return invoiceExists.get(day) !== undefined; },
    saveInvoice(day: string, capturedAt: number, invoice: Invoice) {
      saveInvoice.run(day, capturedAt, invoice.from, invoice.to, JSON.stringify(invoice.lines));
    },
    rollup({ from, to }: Range, timeZone: string): ModelUsage {
      const firstHour = Math.ceil(from / hourMs) * hourMs;
      const lastHour = Math.floor(to / hourMs) * hourMs;
      const fullHours = Math.max(0, (lastHour - firstHour) / hourMs);
      const { usd, hoursReported } = actual.get(firstHour, lastHour) as { usd: number | null; hoursReported: number };
      return { from: instant(from), to: instant(to), timeZone, trackingSince: instant(trackingSince),
        total: totals.get(from, to) as unknown as UsageTotals,
        models: models.all(from, to) as ModelUsage["models"], purposes: purposes.all(from, to) as ModelUsage["purposes"],
        actual: { scope: "cloudflare-account", usd, hoursReported, fullHours,
          partial: hoursReported !== fullHours || firstHour !== from || lastHour !== to,
          invoiceModels: invoiceModels(from, to) },
      };
    },
    close() { db.close(); },
  };
}

export type ModelUsageStore = ReturnType<typeof openModelUsage>;
