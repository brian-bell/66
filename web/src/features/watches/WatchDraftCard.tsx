import { EditorConflict } from "../../components/ui/EditorConflict.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { useState, type FormEvent } from "react";
import { maxRoutineSourceUrl } from "../../../../shared/contracts/routine-web.ts";
import { routineNameLimit } from "../../../../shared/contracts/routine.ts";
import type { WatchConfiguration, WatchDraft, WatchSource, WatchTrigger } from "../../../../shared/contracts/watch.ts";
import { editWatchDraft, previewWatchDraft, startWatchDraft, watchDraftQuery, watchQuery, watchesQuery } from "../../api/watch.ts";
import { WeekdayCheckboxes } from "../routines/RoutineCheckboxes.tsx";
import { CoverageGap, WatchBaselineView, WatchConfigurationView, WatchStateView } from "./WatchDetails.tsx";
import "./watch.css";

function localExpiry(instant: string) {
  const date = new Date(instant);
  if (!Number.isFinite(date.valueOf())) return "";
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function WatchEditor({ configuration, threadId, busy, stale, resolve, onSave, onClose }: {
  configuration: WatchConfiguration;
  threadId: number;
  busy: boolean;
  stale: boolean;
  resolve: (keepMine: boolean) => void;
  onSave: (configuration: WatchConfiguration) => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState(configuration.source);
  const [trigger, setTrigger] = useState(configuration.trigger);
  const [weekdays, setWeekdays] = useState(configuration.schedule.weekdays);
  const [quiet, setQuiet] = useState(!!configuration.quietHours);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || !weekdays.length) return;
    const fields = new FormData(event.currentTarget);
    const value = (key: string) => String(fields.get(key) ?? "").trim();
    const expiry = new Date(value("expiry"));
    if (!Number.isFinite(expiry.valueOf())) return;
    const selectedSource: WatchSource = source.kind === "web"
      ? { kind: "web", url: value("url") }
      : { kind: "github", owner: value("owner"), repo: value("repo"), number: Number(value("number")) };
    onSave({
      name: value("name"),
      source: selectedSource,
      trigger,
      schedule: { weekdays, localTime: value("time") },
      timeZone: value("zone"),
      ...(quiet && { quietHours: { start: value("quiet-start"), end: value("quiet-end") } }),
      expiresAt: value("expiry") === localExpiry(configuration.expiresAt) ? configuration.expiresAt : expiry.toISOString(),
      destination: value("destination") === "activity" ? { kind: "activity" }
        : { kind: "conversation", conversationId: threadId },
    });
  }
  return <form className="watch-editor" onSubmit={save}>
    <fieldset className="watch-fields" disabled={busy}>
      <label>Name<input name="name" maxLength={routineNameLimit} defaultValue={configuration.name} required /></label>
      <label>Source type<select value={source.kind} onChange={(event) => {
        const web = event.target.value === "web";
        setSource(web ? { kind: "web", url: "" } : { kind: "github", owner: "", repo: "", number: 1 });
        setTrigger(web ? "version" : "checks-fail");
      }}><option value="web">Public page</option><option value="github">GitHub pull request</option></select></label>
      {source.kind === "web" ? <label className="watch-source">Public URL<input name="url" type="url" maxLength={maxRoutineSourceUrl} defaultValue={source.url} required /></label>
        : <>
          <label>Repository owner<input name="owner" defaultValue={source.owner} required /></label>
          <label>Repository<input name="repo" defaultValue={source.repo} required /></label>
          <label>Pull request number<input name="number" type="number" min={1} step={1} defaultValue={source.number} required /></label>
        </>}
      <label>Trigger<select value={trigger} onChange={(event) => setTrigger(event.target.value as WatchTrigger)}>
        {source.kind === "github" ? <option value="checks-fail">Checks fail</option> : <>
          <option value="version">Version changes</option>
          <option value="change">Page content changes</option>
        </>}
      </select></label>
      <label>Check time<input name="time" type="time" defaultValue={configuration.schedule.localTime} required /></label>
      <label>Time zone<input name="zone" maxLength={100} defaultValue={configuration.timeZone} required /></label>
      <label>Expiry (device time)<input name="expiry" type="datetime-local" defaultValue={localExpiry(configuration.expiresAt)} required /></label>
      <label>In-app delivery<select name="destination" defaultValue={configuration.destination.kind}>
        <option value="conversation">This chat and Activity</option><option value="activity">Activity only</option>
      </select></label>
    </fieldset>
    <fieldset disabled={busy}>
      <legend>Check days</legend>
      <WeekdayCheckboxes selected={weekdays} onChange={setWeekdays} />
    </fieldset>
    <fieldset disabled={busy}>
      <label><input type="checkbox" checked={quiet} onChange={(event) => setQuiet(event.target.checked)} /> Set quiet hours</label>
      {quiet && <div className="watch-fields">
        <label>Quiet hours start<input name="quiet-start" type="time" required defaultValue={configuration.quietHours?.start ?? "22:00"} /></label>
        <label>Quiet hours end<input name="quiet-end" type="time" required defaultValue={configuration.quietHours?.end ?? "07:00"} /></label>
      </div>}
    </fieldset>
    {stale && <EditorConflict message="This watch draft changed. Choose which copy to edit." disabled={busy} resolve={resolve} />}
    <div className="routine-actions">
      <button type="submit" className="briefing-button" disabled={busy || stale || !weekdays.length}>Save watch draft</button>
      <button type="button" className="routine-secondary" disabled={busy} onClick={onClose}>Cancel editing</button>
    </div>
  </form>;
}

type DraftAction =
  | { kind: "edit"; revision: number; configuration: WatchConfiguration }
  | { kind: "preview"; revision: number }
  | { kind: "start"; revision: number; previewId: string };

export function WatchDraftCard({ threadId, entryId }: { threadId: number; entryId: number }) {
  const client = useQueryClient();
  const query = watchDraftQuery(threadId, entryId);
  const { data, isError, refetch } = useQuery(query);
  const [editing, setEditing] = useState<Pick<WatchDraft, "configuration" | "revision"> & { formRevision: number }>();
  const change = useMutation({
    mutationFn: (action: DraftAction) => {
      if (action.kind === "edit") return editWatchDraft(threadId, entryId, action.revision, action.configuration);
      if (action.kind === "preview") return previewWatchDraft(threadId, entryId, action.revision);
      return startWatchDraft(threadId, entryId, action.revision, action.previewId);
    },
    onSuccess: async (updated: WatchDraft) => {
      await client.cancelQueries({ queryKey: query.queryKey });
      client.setQueryData(query.queryKey, updated);
      setEditing(undefined);
      if (updated.watch) {
        client.setQueryData(watchQuery(updated.watch.id).queryKey, updated.watch);
        void client.invalidateQueries({ queryKey: watchesQuery.queryKey });
      }
    },
    onError: () => { void refetch(); },
  });

  if (!data) return isError ? <p role="alert">Couldn’t load the watch draft. <button type="button" onClick={() => void refetch()}>Try again</button></p>
    : <p role="status" className="muted">Loading watch draft…</p>;
  const { configuration, preview, revision, watch } = data;
  return <section className="watch-card" aria-label="Watch draft">
    <header className="watch-heading">
      <Bell aria-hidden="true" size={20} />
      <h3>{configuration.name}</h3>
    </header>
    {watch ? <>
      <WatchStateView watch={watch} />
      <WatchBaselineView baseline={watch.baseline} timeZone={configuration.timeZone} />
      <CoverageGap gap={watch.coverageGap} />
      <Link to="/watches/$watchId" params={{ watchId: watch.id }} className="briefing-button">Open watch</Link>
    </> : editing ? <WatchEditor key={editing.formRevision} configuration={editing.configuration} threadId={threadId} busy={change.isPending}
      stale={editing.revision !== revision}
      resolve={(keepMine) => {
        setEditing(keepMine ? { ...editing, revision } : { configuration, revision, formRevision: revision });
        change.reset();
      }}
      onClose={() => { setEditing(undefined); change.reset(); }}
      onSave={(configuration) => change.mutate({ kind: "edit", revision: editing.revision, configuration })} />
      : <>
        <WatchConfigurationView configuration={configuration} nextAt={preview?.nextAt} />
        {preview && <>
          <WatchBaselineView baseline={preview.baseline} timeZone={configuration.timeZone} />
          <CoverageGap gap={preview.coverageGap} />
          <p><strong>Example alert</strong> {preview.exampleAlert}</p>
        </>}
        <div className="routine-actions">
          {preview?.canStart && preview.revision === revision
            ? <button type="button" className="briefing-button" disabled={change.isPending}
              onClick={() => change.mutate({ kind: "start", revision, previewId: preview.id })}>Start watch</button>
            : <button type="button" className="briefing-button" disabled={change.isPending}
              onClick={() => change.mutate({ kind: "preview", revision })}>
              {change.isPending ? "Reading source…" : preview ? "Refresh watch preview" : "Preview watch"}
            </button>}
          <button type="button" className="routine-secondary" disabled={change.isPending}
            onClick={() => { setEditing({ configuration, revision, formRevision: revision }); change.reset(); }}>Edit watch draft</button>
        </div>
      </>}
    {change.isError && (!editing || editing.revision === revision) && <p role="alert">{change.error.message}</p>}
  </section>;
}
