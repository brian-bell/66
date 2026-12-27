import { Temporal } from "@js-temporal/polyfill";
import type { GatewaySettings } from "./gateway.ts";
import { hourMs, type GatewayLog, type Invoice, type InvoiceLine, type ModelUsageStore } from "./model-usage.ts";

const twoDaysMs = 48 * hourMs;
const logPollMs = 60_000;
const apiTimeoutMs = 10_000;

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function dollars(value: unknown) { return typeof value === "number" && Number.isFinite(value) ? value : null; }
function whole(value: unknown) { return typeof value === "number" && Number.isSafeInteger(value) ? value : null; }
function tokens(value: unknown) { const n = whole(value); return n !== null && n >= 0 ? n : null; }
export function modelName(value: unknown) {
  return typeof value === "string" && value.length <= 256 && /^(?:@cf\/)?[\w.:-]+(?:\/[\w.:-]+)*$/.test(value) ? value : null;
}

function parseLog(raw: unknown): GatewayLog | undefined {
  const value = object(raw);
  if (!value) return;
  const model = modelName(value.model);
  const input = tokens(value.tokens_in);
  const output = tokens(value.tokens_out);
  const usd = dollars(value.cost);
  const step = tokens(value.step);
  if (model === null && input === null && output === null && usd === null && step === null) return;
  return { model, input, output, usd, step };
}

function parseHours(raw: unknown, from: number, to: number) {
  const history = object(raw)?.history;
  if (!Array.isArray(history)) return;
  const hours: { hour: number; usd: number }[] = [];
  for (const row of history) {
    const value = object(row);
    const start = whole(value?.start_time);
    const end = whole(value?.end_time);
    const usd = dollars(value?.aggregated_value);
    if (start === null || end === null || usd === null) return;
    const hour = start * 1000;
    if (hour % hourMs !== 0 || (end - start) * 1000 !== hourMs) return;
    if (hour >= from && hour < to) hours.push({ hour, usd });
  }
  return hours;
}

function parseInvoice(raw: unknown): Invoice | undefined {
  const result = object(raw);
  const start = whole(result?.period_start);
  const end = whole(result?.period_end);
  if (start === null || end === null || end <= start || result?.currency !== "usd" || !Array.isArray(result.invoice_lines)) return;
  const lines: InvoiceLine[] = [];
  for (const row of result.invoice_lines) {
    const line = object(row);
    const period = object(line?.period);
    const from = whole(period?.start);
    const to = whole(period?.end);
    const amount = whole(line?.amount);
    const quantity = dollars(line?.quantity);
    if (line?.currency !== "usd" || from === null || to === null || amount === null || quantity === null) return;
    // The API has no model field. Only an unambiguous model identifier can label a line.
    const description = modelName(line.description);
    lines.push({ from: from * 1000, to: to * 1000, amountCents: amount, quantity,
      model: description?.includes("/") ? description : null });
  }
  return { from: start * 1000, to: end * 1000, lines };
}

export function startGatewayBilling(settings: Pick<GatewaySettings, "accountId" | "gatewayId">, token: string,
  store: ModelUsageStore, timeZone: () => string, onError: () => void, fetchRequest = globalThis.fetch, now = Date.now) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(settings.accountId)}/ai-gateway`;
  const gateway = `/gateways/${encodeURIComponent(settings.gatewayId)}`;
  const shutdown = new AbortController();
  let logRead: Promise<void> | undefined;
  let billingRead: Promise<void> | undefined;
  let lastHour = -1;

  async function read(path: string) {
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(apiTimeoutMs)]);
    const response = await fetchRequest(`${base}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal, redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      return;
    }
    const envelope = object(await response.json());
    if (envelope?.success === true && object(envelope.result_info)?.has_more !== true) return envelope.result;
  }

  async function logs() {
    for (const { id, log_id } of store.pendingLogs()) {
      if (shutdown.signal.aborted) break;
      try {
        const log = parseLog(await read(`${gateway}/logs/${encodeURIComponent(log_id)}`));
        if (log) store.saveLog(id, log);
        else store.retryLog(id);
      } catch {
        if (!shutdown.signal.aborted) store.retryLog(id);
      }
    }
  }

  async function hourly(from: number, to: number) {
    const query = new URLSearchParams({ value_grouping_window: "hour", start_time: String(from), end_time: String(to) });
    const values = parseHours(await read(`/billing/usage-history?${query}`), from, to);
    if (!values) throw new Error("Hourly billing unavailable");
    store.saveHours(values);
  }

  async function daily(at: number) {
    const day = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone()).toPlainDate().toString();
    if (store.hasInvoice(day)) return;
    const invoice = parseInvoice(await read("/billing/invoice-preview"));
    if (!invoice) throw new Error("Invoice preview unavailable");
    store.saveInvoice(day, at, invoice);
  }

  function failed() { if (!shutdown.signal.aborted) onError(); }
  function wakeLogs() {
    if (!shutdown.signal.aborted) logRead ??= logs().catch(failed).finally(() => { logRead = undefined; });
  }
  function tick() {
    if (shutdown.signal.aborted) return;
    wakeLogs();
    const at = now();
    const hour = Math.floor(at / hourMs) * hourMs;
    if (hour !== lastHour && !billingRead) {
      lastHour = hour;
      billingRead = Promise.all([hourly(hour - twoDaysMs, hour).catch(failed), daily(at).catch(failed)])
        .then(() => {}).finally(() => { billingRead = undefined; });
    }
  }
  const timer = setInterval(tick, logPollMs).unref();
  tick();
  return {
    wakeLogs,
    async close() {
      clearInterval(timer);
      shutdown.abort();
      await Promise.all([logRead, billingRead]);
    },
  };
}
