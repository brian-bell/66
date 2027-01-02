import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";

export const statusPath = "/api/status/v1";
export const revisionPattern = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const outcomes = ["success", "failed", "partial", "running", "overdue", "stopped", "paused", "not_configured", "no_recent_evidence", "unknown"] as const;
const reasons = ["missing_telemetry", "no_runs", "historical", "reply_completed", "reply_failed", "reply_partial", "reply_stopped",
  "request_completed", "request_failed", "request_cut_off", "no_schedule", "schedule_paused", "schedule_overdue", "schedule_pending",
  "occurrence_missed", "run_completed", "run_failed", "run_partial", "run_stopped", "run_in_progress", "gmail_reconnect", "calendar_reconnect",
  "skill_disabled", "search_unavailable", "research_in_progress", "research_completed", "research_failed", "research_partial", "research_stopped",
  "no_active_watches", "watch_overdue", "watch_pending", "watch_observed", "watch_gap"] as const;

export type StatusRow = { outcome: typeof outcomes[number]; reason: typeof reasons[number]; evidenceAt: string | null };
export type ScheduledStatus = StatusRow & { nextDueAt: string | null };
export type StatusConfiguration = { token: string; revision: string; modelId: string };

export function statusTime(value?: number | string | null) {
  const ms = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
}

export function statusRow(outcome: StatusRow["outcome"], reason: StatusRow["reason"], time?: number | string | null): StatusRow {
  return { outcome, reason, evidenceAt: statusTime(time) };
}

export function ageStatus(row: StatusRow, now: number, windowMs: number): StatusRow {
  return row.evidenceAt && now - Date.parse(row.evidenceAt) >= windowMs
    ? { ...row, outcome: "no_recent_evidence", reason: "historical" } : row;
}

export function readStatusToken(path: string) {
  if (!isAbsolute(path)) throw new Error("Status token path must be absolute");
  const location = relative(realpathSync("."), realpathSync(path));
  if (!isAbsolute(location) && location !== ".." && !location.startsWith(`..${sep}`)) {
    throw new Error("Status token file must be outside the checkout");
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || stat.size > 129) {
      throw new Error("Status token must be an owner-only regular file");
    }
    const bytes = Buffer.alloc(130);
    const token = bytes.subarray(0, readSync(fd, bytes)).toString("utf8").replace(/\n$/, "");
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw new Error("Invalid status token file");
    return token;
  } finally {
    closeSync(fd);
  }
}

const timeSchema = { type: "string", format: "date-time" };
const nullableTime = { anyOf: [timeSchema, { type: "null" }] };
const shape = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const rowProperties = { outcome: { type: "string", enum: outcomes }, reason: { type: "string", enum: reasons }, evidenceAt: nullableTime };
const rowSchema = shape(rowProperties);
const scheduledSchema = shape({ ...rowProperties, nextDueAt: nullableTime });
const response = shape({ schemaVersion: { const: 1 }, snapshotAt: timeSchema, revision: { type: "string", pattern: revisionPattern.source },
  service: { const: "ready" }, functions: shape({ chat: rowSchema, models: rowSchema, routines: scheduledSchema,
    deepResearch: rowSchema, watches: scheduledSchema }) });

type Readers = {
  chat(): StatusRow; models(): StatusRow; routines(now: number): ScheduledStatus;
  deepResearch(): Promise<StatusRow>; watches(now: number): ScheduledStatus;
};

export function registerStatus(app: FastifyInstance, config: StatusConfiguration, origin: URL, ownerDigest: Buffer, read: Readers) {
  const digest = (token: string) => createHash("sha256").update(token).digest();
  const expected = digest(config.token);
  if (timingSafeEqual(ownerDigest, expected)) throw new Error("Status token must be separate from the owner token");
  if (!revisionPattern.test(config.revision)) throw new Error("Status requires a build revision");

  async function sample<T extends StatusRow>(read: () => T | Promise<T>, fallback: T) {
    try { return await read(); } catch { return fallback; }
  }
  const unknown = statusRow("unknown", "missing_telemetry");
  const unknownSchedule = { ...unknown, nextDueAt: null };
  const dayMs = 24 * 60 * 60 * 1000;
  app.get(statusPath, {
    exposeHeadRoute: false,
    schema: { response: { 200: response, 401: shape({ error: { type: "string" } }), 403: shape({ error: { type: "string" } }) } },
    async onRequest(request, reply) {
      if (request.url !== statusPath || request.headers.host !== origin.host) return reply.callNotFound();
      if (request.headers.origin !== undefined) return reply.code(403).send({ error: "Unexpected request origin" });
      const bearer = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(request.headers.authorization ?? "")?.[1];
      if (!bearer || !timingSafeEqual(expected, digest(bearer))) {
        return reply.header("WWW-Authenticate", 'Bearer realm="66 status"').code(401).send({ error: "A status key is required" });
      }
    },
  }, async () => {
    const now = Date.now();
    const [chat, models, routines, deepResearch, watches] = await Promise.all([
      sample(read.chat, unknown), sample(read.models, unknown), sample(() => read.routines(now), unknownSchedule),
      sample(read.deepResearch, unknown), sample(() => read.watches(now), unknownSchedule),
    ]);
    return { schemaVersion: 1, snapshotAt: statusTime(now), revision: config.revision, service: "ready", functions: {
      chat: ageStatus(chat, now, dayMs), models: ageStatus(models, now, dayMs), routines,
      deepResearch: deepResearch.outcome === "running" ? deepResearch : ageStatus(deepResearch, now, 7 * dayMs), watches,
    } };
  });
}

export function statusSample(value: unknown, revision: string) {
  const keys = (value: unknown, expected: string[]): value is Record<string, unknown> => typeof value === "object" && value !== null &&
    Object.keys(value).length === expected.length && expected.every((key) => Object.hasOwn(value, key));
  const time = (value: unknown) => typeof value === "string" && statusTime(value) === value;
  if (!keys(value, ["schemaVersion", "snapshotAt", "revision", "service", "functions"]) || value.schemaVersion !== 1 ||
    !time(value.snapshotAt) || value.revision !== revision || value.service !== "ready") return false;
  const names = ["chat", "models", "routines", "deepResearch", "watches"];
  return keys(value.functions, names) && Object.entries(value.functions).every(([name, row]) => {
    const scheduled = name === "routines" || name === "watches";
    return keys(row, ["outcome", "reason", "evidenceAt", ...(scheduled ? ["nextDueAt"] : [])]) &&
      outcomes.some((outcome) => outcome === row.outcome) && reasons.some((reason) => reason === row.reason) &&
      (row.evidenceAt === null || time(row.evidenceAt)) && (!scheduled || row.nextDueAt === null || time(row.nextDueAt));
  });
}
