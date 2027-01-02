import { statusRow, statusTime, type StatusRow, type ScheduledStatus } from "./status.ts";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Watch, WatchAlert, WatchBaseline, WatchCheck, WatchConfiguration, WatchPreview, WatchPullRequest } from "../shared/contracts/watch.ts";
import type { WebBriefingPage } from "../shared/contracts/routine-web.ts";
import { readWebPage } from "./public-web.ts";
import { stableRoutineRecordId, hostTransaction, type RoutineWake } from "./routine-dispatch.ts";
import { afterQuietHours, nextWatchOccurrence } from "./watch-config.ts";
import { cleanFinding } from "./skills/research.ts";

const recentLimit = 12;
const sourceDeadline = 15_000;
const deliveryRetry = 60_000;
const fallbackInterval = 60_000;
const concurrency = 3;

type Sample = WatchBaseline & { fingerprint: string; failures?: string[] };
type Observation = { sample: Sample } | { gap: string };
type SavedPreview = { data: WatchPreview; sample?: Sample; group?: string; fingerprint: string };
type Saved = { id: string; revision: number; state: Watch["state"]; configuration: WatchConfiguration; sample: Sample; nextAt: string | null; gap: string | null };
type Delivery = { watchId: string; id: string; alert: WatchAlert };

export class WatchConflict extends Error {}
export class WatchInputError extends Error {}

const readable = (value: string) => cleanFinding(value).slice(0, 260);
const previewExample = (config: WatchConfiguration) => config.trigger === "version" ? `${config.name}: version changed from v4 to v5.`
  : config.trigger === "change" ? `${config.name}: readable page content changed.`
    : `${config.name}: a check newly failed. Failing check: Build.`;

function versionOf(page: WebBriefingPage) {
  function versions(text: string) {
    const matches = text.matchAll(/(?:\bv|\b(?:version|release)\s*["']?\s*[:=]?\s*["']?\s*)(\d+(?:\.\d+){0,3}(?:-[a-z0-9.]+)?)(?!\w|\.\d)/gi);
    return [...new Set([...matches].map((match) => `v${match[1]!.toLowerCase()}`))];
  }
  const title = versions(page.title ?? "");
  if (title.length === 1) return title[0];
  if (title.length > 1) return;
  const body = versions(page.excerpt ?? "");
  if (body.length === 1) return body[0];
}

function baseline({ value, observedAt, url }: Sample): WatchBaseline {
  return { value, observedAt, url };
}

async function approvedRead(url: string, signal: AbortSignal) {
  return (await readWebPage(url, signal, undefined, undefined, false, async (target) => target === url)).page;
}

type WatchOptions = {
  path: string;
  now?: () => Date;
  readPage?: (url: string, signal: AbortSignal) => Promise<WebBriefingPage>;
  readPullRequest?: (owner: string, repo: string, number: number, signal: AbortSignal) => Promise<WatchPullRequest>;
  publish: (conversationId: number, alert: WatchAlert) => Promise<void>;
  arm?: (wake: RoutineWake | null) => Promise<void>;
  onError?: () => void;
};

export function openWatches(options: WatchOptions) {
  const now = options.now ?? (() => new Date());
  const read = options.readPage ?? approvedRead;
  const database = new DatabaseSync(options.path);
  const stop = new AbortController();
  database.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS watch_previews (
      id TEXT PRIMARY KEY,
      record TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS watches (
      id TEXT PRIMARY KEY,
      preview_id TEXT NOT NULL UNIQUE,
      group_key TEXT,
      revision INTEGER NOT NULL,
      state TEXT NOT NULL,
      configuration TEXT NOT NULL,
      sample TEXT NOT NULL,
      next_at TEXT,
      expires_at TEXT NOT NULL,
      gap TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_watch_per_draft ON watches (group_key) WHERE group_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS watch_wakes ON watches (next_at, expires_at) WHERE state = 'active';
    CREATE INDEX IF NOT EXISTS watch_status_active ON watches (expires_at) WHERE state = 'active';
    CREATE TABLE IF NOT EXISTS watch_checks (
      watch_id TEXT NOT NULL,
      due_at TEXT NOT NULL,
      record TEXT NOT NULL,
      PRIMARY KEY (watch_id, due_at)
    );
    CREATE TABLE IF NOT EXISTS watch_alerts (
      id TEXT PRIMARY KEY,
      watch_id TEXT NOT NULL,
      due_at TEXT NOT NULL,
      publish_at TEXT,
      record TEXT NOT NULL,
      UNIQUE (watch_id, due_at)
    );
    CREATE INDEX IF NOT EXISTS watch_delivery ON watch_alerts (publish_at) WHERE publish_at IS NOT NULL;
  `);
  const selectWatch = database.prepare("SELECT * FROM watches WHERE id = ?");
  const selectPreview = database.prepare("SELECT record FROM watch_previews WHERE id = ?");
  const storedPreview = (id: string) => {
    const row = selectPreview.get(id);
    return row ? JSON.parse(String(row.record)) as SavedPreview : undefined;
  };
  const selectByPreview = database.prepare("SELECT id FROM watches WHERE preview_id = ?");
  const selectByGroup = database.prepare("SELECT id FROM watches WHERE group_key = ?");
  const readRecord = (id: string): Saved | undefined => {
    const row = selectWatch.get(id);
    if (!row) return;
    return {
      id, revision: Number(row.revision), state: row.state as Saved["state"],
      configuration: JSON.parse(String(row.configuration)), sample: JSON.parse(String(row.sample)),
      nextAt: row.next_at as string | null, gap: row.gap as string | null,
    };
  };
  const endWatches = database.prepare(`
    UPDATE watches SET state = 'expired', next_at = NULL, revision = revision + 1
    WHERE state = 'active' AND expires_at <= ?
  `);
  const findDue = database.prepare(`
    SELECT id FROM watches WHERE state = 'active' AND next_at <= ? ORDER BY next_at, id LIMIT ?
  `);
  const statusWatches = database.prepare(`SELECT id, configuration, next_at FROM watches WHERE state = 'active' AND expires_at > ?`);
  const latestCheck = database.prepare(`SELECT json_extract(record, '$.status') AS status, json_extract(record, '$.checkedAt') AS checked_at
    FROM watch_checks WHERE watch_id = ? ORDER BY due_at DESC LIMIT 1`);
  const selectHistory = database.prepare("SELECT record FROM watch_checks WHERE watch_id = ? ORDER BY due_at DESC LIMIT ?");
  const selectAlerts = database.prepare("SELECT record FROM watch_alerts WHERE watch_id = ? ORDER BY due_at DESC LIMIT ?");
  const recordCheck = database.prepare("INSERT OR IGNORE INTO watch_checks (watch_id, due_at, record) VALUES (?, ?, ?)");
  const updateBaseline = database.prepare("UPDATE watches SET sample = ?, next_at = ?, gap = ? WHERE id = ?");
  const recordAlert = database.prepare("INSERT OR IGNORE INTO watch_alerts (id, watch_id, due_at, publish_at, record) VALUES (?, ?, ?, ?, ?)");
  const readPending = database.prepare(`
    SELECT a.watch_id AS watchId, a.id, a.record
    FROM watch_alerts a JOIN watches w ON w.id = a.watch_id
    WHERE w.state = 'active' AND a.publish_at <= ? ORDER BY a.publish_at, a.id LIMIT ?
  `);
  const rescheduleAlert = database.prepare("UPDATE watch_alerts SET publish_at = ? WHERE id = ?");
  const expires = database.prepare(`
    SELECT scheduled.id, scheduled.due FROM (
      SELECT id, min(coalesce(next_at, expires_at), expires_at) AS due FROM watches WHERE state = 'active'
      UNION ALL
      SELECT w.id, a.publish_at FROM watch_alerts a JOIN watches w ON w.id = a.watch_id
        WHERE w.state = 'active' AND a.publish_at IS NOT NULL
    ) scheduled ORDER BY scheduled.due, scheduled.id LIMIT 1
  `);
  const save = database.prepare("INSERT INTO watch_previews (id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record");

  function readWatch(id: string): Watch | undefined {
    endWatches.run(now().toISOString());
    const item = readRecord(id);
    if (!item) return;
    return {
      id, revision: item.revision, configuration: item.configuration, state: item.state, baseline: baseline(item.sample),
      nextAt: item.nextAt, ...(item.gap && { coverageGap: item.gap }),
      checks: selectHistory.all(id, recentLimit).map(({ record }) => JSON.parse(String(record))),
      alerts: selectAlerts.all(id, recentLimit).map(({ record }) => JSON.parse(String(record))),
    };
  }

  async function observe(config: WatchConfiguration): Promise<Observation> {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(sourceDeadline)]);
    const { source } = config;
    try {
      if (source.kind === "github") {
        if (!options.readPullRequest) return { gap: "GitHub check access is unavailable." };
        const result = await options.readPullRequest(source.owner, source.repo, source.number, signal);
        if (result.kind === "unavailable") return { gap: readable(result.reason) || "GitHub check access is unavailable." };
        if (!result.checks.length) return { gap: "GitHub reported no checks for the current pull request head." };
        const failures = [...new Set(result.checks.filter((check) => check.status === "failed").map((check) => readable(check.name)))].filter(Boolean).sort();
        const pending = result.checks.filter((check) => check.status === "pending").length;
        const value = failures.length ? `Failing: ${failures.join(", ")}` : pending ? `${pending} pending; no failures` : "No failing checks";
        return { sample: { observedAt: now().toISOString(), url: result.url, value: readable(value),
          fingerprint: JSON.stringify([result.head, failures, pending]), failures } };
      }
      const page = await read(source.url, signal);
      if (page.status !== "available" || !page.excerpt) return { gap: "The approved public page was unavailable or unreadable." };
      const observedAt = now().toISOString();
      if (config.trigger === "version") {
        const version = versionOf(page);
        if (!version) return { gap: "No unambiguous version appeared in the readable page text." };
        return { sample: { observedAt, url: source.url, value: version, fingerprint: version } };
      }
      const text = cleanFinding(page.excerpt);
      const fingerprint = createHash("sha256").update(text).digest("hex");
      return { sample: { observedAt, url: source.url, value: `Readable page text (${fingerprint.slice(0, 8)})`, fingerprint } };
    } catch {
      return { gap: source.kind === "github" ? "GitHub check access is unavailable." : "The approved public page could not be read." };
    }
  }

  async function preview(id: string, revision: number, configuration: WatchConfiguration, group?: string) {
    const fingerprint = JSON.stringify([group, revision, configuration]);
    const current = storedPreview(id);
    if (current && current.fingerprint !== fingerprint) throw new WatchConflict("This request already belongs to another watch preview.");
    if (current?.data.canStart) return current.data;
    const missingOccurrence = { gap: "Choose an expiry that leaves at least one scheduled check." };
    const read = nextWatchOccurrence(configuration, now()) ? await observe(configuration) : missingOccurrence;
    const nextAt = nextWatchOccurrence(configuration, now());
    const reading = nextAt ? read : missingOccurrence;
    if (stop.signal.aborted) throw new WatchInputError("Watch scheduling is shutting down.");
    const result: WatchPreview = {
      id, revision, configuration, nextAt, exampleAlert: previewExample(configuration),
      canStart: Boolean(nextAt && "sample" in reading),
      ...("sample" in reading ? { baseline: baseline(reading.sample) } : { coverageGap: reading.gap }),
    };
    return hostTransaction(database, () => {
      const existing = storedPreview(id);
      if (existing && existing.fingerprint !== fingerprint) throw new WatchConflict("This request already belongs to another watch preview.");
      if (existing?.data.canStart) return existing.data;
      save.run(id, JSON.stringify({ data: result, ...reading, group, fingerprint }));
      return result;
    });
  }

  function start(previewId: string, revision: number, group?: string) {
    const existing = hostTransaction(database, () => {
      const receipt = storedPreview(previewId);
      if (!receipt || receipt.group !== group || receipt.data.revision !== revision || !receipt.sample || !receipt.data.canStart) {
        throw new WatchConflict("Review an available baseline from the latest preview before starting.");
      }
      const old = selectByPreview.get(previewId);
      if (old) return String(old.id);
      if (group && selectByGroup.get(group)) throw new WatchConflict("A different revision of this draft was already started.");
      const config = receipt.data.configuration;
      const nextAt = nextWatchOccurrence(config, now());
      if (!nextAt) throw new WatchConflict("The first check would be after expiry. Update the schedule and review it again.");
      const id = randomUUID();
      database.prepare(`
        INSERT INTO watches (id, preview_id, group_key, revision, state, configuration, sample, next_at, expires_at)
        VALUES (?, ?, ?, 1, 'active', ?, ?, ?, ?)
      `).run(id, previewId, group ?? null, JSON.stringify(config), JSON.stringify(receipt.sample), nextAt, config.expiresAt);
      return id;
    });
    wake();
    return readWatch(existing)!;
  }

  function cancel(id: string, revision: number) {
    const result = hostTransaction(database, () => {
      const current = readWatch(id);
      if (!current) return;
      if (current.state === "cancelled" && current.revision === revision + 1) return current;
      if (current.revision !== revision || current.state !== "active") throw new WatchConflict("The watch changed. Reload before cancelling.");
      database.prepare("UPDATE watches SET state = 'cancelled', next_at = NULL, revision = revision + 1 WHERE id = ?").run(id);
      return readWatch(id);
    });
    wake();
    return result;
  }

  async function check(item: Saved) {
    const { configuration, nextAt } = item;
    if (!nextAt) return;
    const outcome = await observe(configuration);
    if (stop.signal.aborted) return;
    const checkedAt = now().toISOString();
    hostTransaction(database, () => {
      endWatches.run(checkedAt);
      const current = readRecord(item.id);
      if (current?.state !== "active" || current.revision !== item.revision || current.nextAt !== nextAt) return;
      const previous = current.sample;
      let sample = previous;
      let check: WatchCheck;
      let text: string | undefined;
      if ("gap" in outcome) {
        check = { scheduledAt: nextAt, checkedAt, status: "unavailable", detail: outcome.gap };
      } else {
        sample = outcome.sample;
        const failures = sample.failures?.filter((name) => !previous.failures?.includes(name));
        if (configuration.trigger === "checks-fail") {
          if (failures?.length) text = `${configuration.name}: newly failing checks: ${failures.join(", ")}.`;
        } else if (sample.fingerprint !== previous.fingerprint) {
          text = configuration.trigger === "version" ? `${configuration.name}: version changed from ${previous.value} to ${sample.value}.`
            : `${configuration.name}: readable page content changed.`;
        }
        check = { scheduledAt: nextAt, checkedAt, status: text ? "changed" : "unchanged", detail: text ?? sample.value };
      }
      if (!recordCheck.run(item.id, nextAt, JSON.stringify(check)).changes) return;
      updateBaseline.run(JSON.stringify(sample), nextWatchOccurrence(configuration, new Date(checkedAt)),
        "gap" in outcome ? outcome.gap : null, item.id);
      if (text) {
        const id = stableRoutineRecordId(`watch-alert:${item.id}:${nextAt}`);
        const alert: WatchAlert = { id, createdAt: checkedAt, text, url: sample.url };
        const publishAt = configuration.destination.kind === "conversation"
          ? new Date(afterQuietHours(configuration, checkedAt).epochMilliseconds).toISOString() : null;
        recordAlert.run(id, item.id, nextAt, publishAt, JSON.stringify(alert));
      }
    });
  }

  async function deliver(row: Delivery) {
    const item = readRecord(row.watchId);
    if (item?.state !== "active" || item.configuration.destination.kind !== "conversation") return;
    const current = now().toISOString();
    if (Date.parse(current) >= Date.parse(item.configuration.expiresAt)) return;
    const allowed = afterQuietHours(item.configuration, current).epochMilliseconds;
    if (allowed > Date.parse(current)) {
      rescheduleAlert.run(new Date(allowed).toISOString(), row.id);
      return;
    }
    try {
      await options.publish(item.configuration.destination.conversationId, row.alert);
      rescheduleAlert.run(null, row.id);
    } catch {
      rescheduleAlert.run(new Date(now().getTime() + deliveryRetry).toISOString(), row.id);
      options.onError?.();
    }
  }

  let running: Promise<void> | undefined;
  let fallback: ReturnType<typeof setInterval> | undefined;
  const inProgress = new Set<Promise<unknown>>();
  function checkSchedule() {
    if (stop.signal.aborted) return Promise.resolve();
    if (!running) running = (async () => {
      const time = now().toISOString();
      endWatches.run(time);
      const due = findDue.all(time, concurrency).flatMap(({ id }) => readRecord(String(id)) ?? []);
      await Promise.all(due.map(check));
      const pending = readPending.all(now().toISOString(), concurrency).map((row) =>
        ({ watchId: String(row.watchId), id: String(row.id), alert: JSON.parse(String(row.record)) }));
      await Promise.all(pending.map(deliver));
      const next = !stop.signal.aborted && expires.get();
      if (!stop.signal.aborted) await options.arm?.(next ? { dueAt: String(next.due), routineId: String(next.id), revision: 0 } : null);
    })().finally(() => { running = undefined; });
    return running;
  }

  function status(time: number): ScheduledStatus {
    const clock = new Date(time).toISOString();
    const active = statusWatches.iterate(clock);
    let selected: StatusRow | undefined;
    let priority = -1;
    let nextDueAt: string | null = null;
    for (const watch of active) {
      const next = statusTime(watch.next_at as string | null);
      if (next && (!nextDueAt || next < nextDueAt)) nextDueAt = next;
      const last = latestCheck.get(watch.id!);
      const checked = statusTime(last?.checked_at as string | undefined);
      const following = next && next <= clock && nextWatchOccurrence(JSON.parse(String(watch.configuration)), new Date(next));
      const overdue = following && following <= clock;
      const gap = last?.status === "unavailable";
      const observed = last?.status === "changed" || last?.status === "unchanged";
      const [rank, row] = overdue ? [4, statusRow("overdue", "watch_overdue", next)] as const
        : gap ? [3, statusRow("partial", "watch_gap", checked)] as const
        : next && next <= clock ? [2, statusRow("running", "watch_pending", next)] as const
        : observed ? [1, statusRow("success", "watch_observed", checked)] as const
        : [0, statusRow("no_recent_evidence", "no_runs")] as const;
      if (rank > priority || (rank === priority && (row.evidenceAt ?? "") > (selected?.evidenceAt ?? ""))) {
        priority = rank;
        selected = row;
      }
    }
    return { ...(selected ?? statusRow("not_configured", "no_active_watches")), nextDueAt };
  }

  function wake() { void checkSchedule().catch(() => options.onError?.()); }
  return {
    preview(id: string, revision: number, configuration: WatchConfiguration, group?: string) {
      if (stop.signal.aborted) throw new WatchInputError("Watch scheduling is shutting down.");
      const pending = preview(id, revision, configuration, group);
      inProgress.add(pending);
      void pending.then(() => inProgress.delete(pending), () => inProgress.delete(pending));
      return pending;
    },
    findPreview(id: string) { return storedPreview(id)?.data; },
    findByGroup(group: string) {
      const row = selectByGroup.get(group);
      return row && readWatch(String(row.id));
    },
    start,
    cancel,
    readWatch,
    list: () => ({ watches: database.prepare("SELECT id FROM watches ORDER BY rowid DESC").all().flatMap(({ id }) => readWatch(String(id)) ?? []) }),
    status,
    checkSchedule,
    resume() {
      if (stop.signal.aborted) return;
      fallback ??= setInterval(wake, fallbackInterval).unref();
      wake();
    },
    async close() {
      stop.abort();
      clearInterval(fallback);
      await Promise.allSettled([running, ...inProgress]);
      database.close();
    },
  };
}
export type Watches = ReturnType<typeof openWatches>;
