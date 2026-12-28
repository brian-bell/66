import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Bell, ChevronRight } from "lucide-react";
import { useState } from "react";
import { routineSourceUrl } from "../../../../shared/contracts/routine-web.ts";
import type { Watch, WatchAlert, WatchBaseline, WatchCheck, WatchConfiguration } from "../../../../shared/contracts/watch.ts";
import { capabilitiesQuery } from "../../api/chat.ts";
import { cancelWatch, watchQuery, watchesQuery } from "../../api/watch.ts";
import { occurrenceLabel } from "../routines/occurrenceLabel.ts";
import { weekdayNames } from "../routines/RoutineCheckboxes.tsx";
import "./watch.css";

const triggerLabels = { version: "Version changes", change: "Page content changes", "checks-fail": "Checks fail" };
const stateLabels = { active: "Active", cancelled: "Cancelled", expired: "Expired" };
const checkLabels = { unchanged: "Unchanged", changed: "Changed", unavailable: "Unavailable" };

function WatchTime({ instant, timeZone }: { instant: string; timeZone: string }) {
  return <time dateTime={instant}>{occurrenceLabel(instant, timeZone)}</time>;
}

function ExpiryTime({ instant, timeZone }: { instant: string; timeZone: string }) {
  const label = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(instant));
  return <time dateTime={instant}>{label}</time>;
}

function ExternalSource({ url, label }: { url: string; label?: string }) {
  const href = routineSourceUrl(url);
  return href ? <a href={href} target="_blank" rel="noreferrer">{label ?? href}</a> : (label ?? url);
}

export function WatchConfigurationView({ configuration, nextAt }: { configuration: WatchConfiguration; nextAt?: string | null }) {
  const { source, schedule, timeZone, quietHours, expiresAt, destination, trigger } = configuration;
  const github = source.kind === "github" ? source : undefined;
  return <dl className="watch-details">
    <dt>Source</dt>
    <dd>{github ? <ExternalSource
      url={`https://github.com/${encodeURIComponent(github.owner)}/${encodeURIComponent(github.repo)}/pull/${github.number}`}
      label={`${github.owner}/${github.repo} #${github.number}`} />
      : source.kind === "web" && <ExternalSource url={source.url} />}</dd>
    <dt>Trigger</dt><dd>{triggerLabels[trigger]}</dd>
    <dt>Check schedule</dt><dd>{schedule.weekdays.map((day) => weekdayNames[day - 1]?.slice(0, 3)).join(", ")} · {schedule.localTime} · {timeZone}</dd>
    <dt>Quiet hours</dt><dd>{quietHours ? `${quietHours.start}–${quietHours.end} · ${timeZone}` : "None"}</dd>
    <dt>Expires</dt><dd><ExpiryTime instant={expiresAt} timeZone={timeZone} /> · {timeZone}</dd>
    <dt>In-app delivery</dt><dd>{destination.kind === "activity" ? "Activity only" : <>
      <Link to="/chat/$threadId" params={{ threadId: String(destination.conversationId) }}>Destination chat</Link> and Activity
    </>}</dd>
    {nextAt !== undefined && <><dt>Next check</dt><dd>{nextAt ? <WatchTime instant={nextAt} timeZone={timeZone} /> : "None scheduled"}</dd></>}
  </dl>;
}

export function WatchBaselineView({ baseline, timeZone }: { baseline?: WatchBaseline; timeZone: string }) {
  return <div className="watch-panel">
    <p><strong>Baseline</strong> {baseline?.value ?? "Unavailable"}</p>
    {baseline && <p className="muted">Observed <WatchTime instant={baseline.observedAt} timeZone={timeZone} /> · {timeZone} · <ExternalSource url={baseline.url} label="Source" /></p>}
  </div>;
}

export function CoverageGap({ gap }: { gap?: string }) {
  return gap ? <p><strong>Coverage gap</strong> {gap}</p> : null;
}

export function WatchStateView({ watch }: { watch: Watch }) {
  return <p>{stateLabels[watch.state]}{watch.nextAt && <> · Next check <WatchTime instant={watch.nextAt} timeZone={watch.configuration.timeZone} /></>}</p>;
}

function CheckDetails({ check, timeZone }: { check: WatchCheck; timeZone: string }) {
  return <>
    <p><strong>{checkLabels[check.status]}</strong> · <WatchTime instant={check.checkedAt} timeZone={timeZone} /></p>
    <p className="muted">{check.detail}</p>
  </>;
}

function AlertDetails({ alert, timeZone }: { alert: WatchAlert; timeZone: string }) {
  return <>
    <p><WatchTime instant={alert.createdAt} timeZone={timeZone} /> · <ExternalSource url={alert.url} label="Source" /></p>
    <p>{alert.text}</p>
  </>;
}

const detailRoute = getRouteApi("/watches/$watchId");

export function WatchDetail() {
  const { watchId } = detailRoute.useParams();
  const client = useQueryClient();
  const query = watchQuery(watchId);
  const { data: watch, isError, refetch } = useQuery(query);
  const [confirm, setConfirm] = useState(false);
  const cancel = useMutation({
    mutationFn: (revision: number) => cancelWatch(watchId, revision),
    onSuccess: async (updated) => {
      await client.cancelQueries({ queryKey: query.queryKey });
      client.setQueryData(query.queryKey, updated);
      void client.invalidateQueries({ queryKey: watchesQuery.queryKey });
      void client.invalidateQueries({ queryKey: ["watch-draft"] });
      setConfirm(false);
    },
    onError: () => { void refetch(); },
  });
  return <main id="main" className="chat-scroll" tabIndex={-1}>
    <div className="chat-content connections routines watch-panel">
      <Link to="/routines" className="routine-back">Routines</Link>
      <h2>{watch?.configuration.name ?? "Watch"}</h2>
      {isError && <p role="alert">Couldn’t load the watch. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
      {!watch && !isError && <p role="status">Loading watch…</p>}
      {watch && <>
        <section className="watch-card" aria-label="Watch settings">
          <p role="status">{stateLabels[watch.state]}</p>
          <WatchConfigurationView configuration={watch.configuration} nextAt={watch.nextAt} />
          <WatchBaselineView baseline={watch.baseline} timeZone={watch.configuration.timeZone} />
          <CoverageGap gap={watch.coverageGap} />
          {watch.state === "active" && (confirm ? <div className="routine-actions">
            <button className="briefing-button" type="button" disabled={cancel.isPending}
              onClick={() => cancel.mutate(watch.revision)}>Confirm cancellation</button>
            <button className="routine-secondary" type="button" disabled={cancel.isPending}
              onClick={() => { setConfirm(false); cancel.reset(); }}>Keep watch</button>
          </div> : <div className="routine-actions">
            <button className="routine-secondary" type="button" onClick={() => setConfirm(true)}>Cancel watch</button>
          </div>)}
          {cancel.isError && <p role="alert">{cancel.error.message}</p>}
        </section>
        <section className="watch-card" aria-labelledby="watch-alerts">
          <h3 id="watch-alerts">Alerts</h3>
          {watch.alerts.length ? <ul className="watch-checks">{watch.alerts.map((alert) =>
            <li key={alert.id}><AlertDetails alert={alert} timeZone={watch.configuration.timeZone} /></li>)}</ul>
            : <p className="muted">No alerts yet.</p>}
        </section>
        <section className="watch-card" aria-labelledby="watch-check-history">
          <h3 id="watch-check-history">Check history</h3>
          {watch.checks.length ? <ul className="watch-checks">{watch.checks.map((check) =>
            <li key={check.scheduledAt}><CheckDetails check={check} timeZone={watch.configuration.timeZone} /></li>)}</ul>
            : <p className="muted">No checks yet.</p>}
        </section>
      </>}
    </div>
  </main>;
}

function useWatchList() {
  const { data: capabilities } = useQuery(capabilitiesQuery);
  return useQuery({ ...watchesQuery, enabled: !!capabilities?.watches });
}

export function RoutineWatches() {
  const { data, isError, refetch } = useWatchList();
  if (!data?.watches.length && !isError) return null;
  return <section className="watch-panel" aria-labelledby="routine-watch-heading">
    <h3 id="routine-watch-heading">Watches</h3>
    {isError && <p role="alert">Couldn’t load watches. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
    {data?.watches.map((watch) => <Link key={watch.id} to="/watches/$watchId" params={{ watchId: watch.id }} className="briefing-result routine-card">
      <div>
        <h3>{watch.configuration.name}</h3>
        <WatchStateView watch={watch} />
        <CoverageGap gap={watch.coverageGap} />
      </div>
      <ChevronRight aria-hidden="true" />
    </Link>)}
  </section>;
}

export function WatchActivity() {
  const { data, isError, refetch } = useWatchList();
  if (!data?.watches.length && !isError) return null;
  const alerts = (data?.watches ?? []).flatMap((watch) => watch.alerts.map((alert) => ({ watch, alert })))
    .sort((a, b) => b.alert.createdAt.localeCompare(a.alert.createdAt)).slice(0, 20);
  const checks = (data?.watches ?? []).flatMap((watch) => watch.checks.map((check) => ({ watch, check })))
    .sort((a, b) => b.check.checkedAt.localeCompare(a.check.checkedAt)).slice(0, 20);
  return <section className="watch-panel watch-activity" aria-labelledby="activity-watch-heading">
    <h3 id="activity-watch-heading">Watches</h3>
    {isError && <p role="alert">Couldn’t load watch activity. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
    {alerts.length > 0 && <ul className="activity-surface watch-checks" aria-label="Watch alerts">
      {alerts.map(({ watch, alert }) => <li key={alert.id}>
        <Link to="/watches/$watchId" params={{ watchId: watch.id }}><Bell size={16} aria-hidden="true" /> {watch.configuration.name}</Link>
        <AlertDetails alert={alert} timeZone={watch.configuration.timeZone} />
      </li>)}
    </ul>}
    {checks.length > 0 ? <ul className="activity-surface watch-checks" aria-label="Watch checks">
      {checks.map(({ watch, check }) => <li key={`${watch.id}:${check.scheduledAt}`}>
        <Link to="/watches/$watchId" params={{ watchId: watch.id }}>{watch.configuration.name}</Link>
        <CheckDetails check={check} timeZone={watch.configuration.timeZone} />
      </li>)}
    </ul> : <p className="muted">No watch checks yet.</p>}
  </section>;
}
