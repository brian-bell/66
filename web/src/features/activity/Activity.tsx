import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Activity as ActivityIcon, AlertCircle, ArrowRight, CalendarDays, Check, CirclePause,
  Clock3, Minus, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import type { BriefingActivity } from "../../../../shared/contracts/activity.ts";
import { morningBriefingId, morningBriefingName } from "../../../../shared/contracts/routine.ts";
import { briefingActivity } from "../../api/briefing.ts";
import { ModelUsage } from "./ModelUsage.tsx";
import { WatchActivity } from "../watches/WatchDetails.tsx";
import "./activity.css";

export const briefingStatusLabels: Record<BriefingActivity["status"], string> = {
  queued: "Queued",
  skipped: "Skipped",
  running: "Running",
  succeeded: "Succeeded",
  partial: "Partial",
  failed: "Failed",
  interrupted: "Interrupted",
};

const statusIcons = {
  queued: Clock3,
  skipped: Minus,
  running: ActivityIcon,
  succeeded: Check,
  partial: TriangleAlert,
  failed: AlertCircle,
  interrupted: CirclePause,
};

const formatters = new Map<string, {
  date: Intl.DateTimeFormat;
  time: Intl.DateTimeFormat;
  dateTime: Intl.DateTimeFormat;
}>();

function runFormatters(timeZone: string) {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  const date = { weekday: "long", month: "long", day: "numeric", year: "numeric" } as const;
  const time = { hour: "numeric", minute: "2-digit", timeZoneName: "short" } as const;
  const result = {
    date: new Intl.DateTimeFormat(undefined, { ...date, timeZone }),
    time: new Intl.DateTimeFormat(undefined, { ...time, timeZone }),
    dateTime: new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", ...time, timeZone }),
  };
  formatters.set(timeZone, result);
  return result;
}

function activityTime(run: BriefingActivity) {
  return new Date(run.requestedAt === undefined ? run.scheduledAt : run.scheduledAt ?? run.requestedAt);
}

function groupRuns(runs: BriefingActivity[]) {
  const days: { key: string; label: string; runs: BriefingActivity[] }[] = [];
  const sections = new Map<string, number>();
  for (const run of runs) {
    const label = runFormatters(run.timeZone).date.format(activityTime(run));
    const previous = days.at(-1);
    if (previous?.label === label) previous.runs.push(run);
    else {
      const section = (sections.get(label) ?? 0) + 1;
      sections.set(label, section);
      days.push({ key: `${label}-${section}`, label, runs: [run] });
    }
  }
  return days;
}

function ActivityPlaceholder() {
  return (
    <div className="activity-placeholder" role="status">
      <span className="sr-only">Loading activity…</span>
      <div aria-hidden="true" className="activity-placeholder-date" />
      <div aria-hidden="true" className="activity-surface">
        {[0, 1, 2].map((row) => (
          <div key={row} className="activity-row activity-placeholder-row">
            <div className="activity-run-icon" />
            <div className="activity-placeholder-lines"><span /><span /></div>
            <span className="activity-placeholder-status" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function Activity() {
  const { data, isError, isFetching, refetch } = useQuery(briefingActivity);
  const days = useMemo(() => groupRuns(data ?? []), [data]);

  return (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <section className="chat-content activity-page" aria-labelledby="activity-heading">
        <header className="activity-header">
          <h2 id="activity-heading">Activity</h2>
          <p>Briefing history, watches, and model usage</p>
        </header>
        <ModelUsage />
        <WatchActivity />
        {isError && (
          <div className="activity-surface activity-error" role="alert">
            <AlertCircle aria-hidden="true" />
            <p>{data ? "Couldn’t refresh activity. Showing the last loaded runs." : "Couldn’t load activity."}</p>
            <button className="activity-control" type="button" disabled={isFetching} onClick={() => void refetch()}>
              {isFetching ? "Retrying…" : "Try again"}
            </button>
          </div>
        )}
        {!data && !isError && <ActivityPlaceholder />}
        {data?.length === 0 && !isError && (
          <div className="activity-surface activity-empty">
            <span className="activity-run-icon"><CalendarDays aria-hidden="true" /></span>
            <h3>No briefing runs yet</h3>
            <p>Run your first briefing from Routines.</p>
            <Link className="activity-control" to="/routines/$routineId" params={{ routineId: morningBriefingId }}>
              Open routine <ArrowRight aria-hidden="true" />
            </Link>
          </div>
        )}
        {days.length > 0 && (
          <div className="activity-groups" role="region" aria-label="Briefing runs">
            {days.map(({ key, label, runs }) => (
              <section className="activity-day" key={key}>
                <h3>{label}</h3>
                <BriefingRunList runs={runs} dateInHeading />
              </section>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

function BriefingRunRow({ run, dateInHeading }: { run: BriefingActivity; dateInHeading: boolean }) {
  const formats = runFormatters(run.timeZone);
  const timestamp = activityTime(run);
  const primaryTime = dateInHeading ? formats.time : formats.dateTime;
  const started = run.requestedAt ? new Date(run.requestedAt) : undefined;
  const late = run.scheduledAt && started && formats.dateTime.format(timestamp) !== formats.dateTime.format(started);
  const startedTime = started && formats.date.format(timestamp) === formats.date.format(started) ? formats.time : formats.dateTime;
  const StatusIcon = statusIcons[run.status];
  const linkLabel = run.status === "running" ? "Open run" : "Open result";

  return (
    <li className="activity-row">
      <span className="activity-run-icon"><CalendarDays aria-hidden="true" /></span>
      <div className="activity-identity">
        <p className="activity-name">{run.routineName ?? morningBriefingName}</p>
        <p className="activity-time">
          <time dateTime={timestamp.toISOString()}>{primaryTime.format(timestamp)}</time>
          <span aria-hidden="true">·</span>{run.scheduledAt ? "Scheduled" : "Manual"}
        </p>
        {late && <p className="activity-time">
          Started <time dateTime={run.requestedAt}>{startedTime.format(started)}</time>
        </p>}
      </div>
      <div className="activity-outcome" role="status">
        <span className="activity-status" data-status={run.status}>
          <StatusIcon aria-hidden="true" />{briefingStatusLabels[run.status]}
        </span>
        {run.reason && <p className="activity-reason">{run.reason}</p>}
      </div>
      {started && (
        <Link className="activity-result-link" to="/chat/$threadId" params={{ threadId: String(run.conversationId) }}
          search={{ briefing: run.requestId }} aria-label={`${linkLabel} for briefing from ${formats.dateTime.format(timestamp)}${run.routineName ? `, ${run.routineName}` : ""}`}>
          <span>{linkLabel}</span><ArrowRight aria-hidden="true" />
        </Link>
      )}
    </li>
  );
}

export function BriefingRunList({ runs, dateInHeading = false }: { runs: BriefingActivity[]; dateInHeading?: boolean }) {
  return (
    <ol className="activity-surface activity-list" role="list" aria-label={dateInHeading ? undefined : "Briefing runs"}>
      {runs.map((run) => <BriefingRunRow key={run.requestId} run={run} dateInHeading={dateInHeading} />)}
    </ol>
  );
}
