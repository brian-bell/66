import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarDays, Pencil } from "lucide-react";
import { useRef, useState } from "react";
import { briefingSourceIds, routineNameLimit, type BriefingSourceId, type RoutineDraft,
  type RoutineDraftPreview } from "../../../../shared/contracts/routine.ts";
import { maxRoutineInstructions, maxRoutineSourceUrl, maxRoutineWebSources, routineSourceUrl,
  type WebSourceStatus } from "../../../../shared/contracts/routine-web.ts";
import { confirmRoutineDraft, routineDraftQuery, routineQuery, routinesQuery, updateRoutineDraft } from "../../api/routine.ts";
import { occurrenceLabel } from "../routines/occurrenceLabel.ts";
import "./routine-draft.css";

const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const sources: Record<BriefingSourceId, string> = { calendar: "Calendar", gmail: "Gmail", github: "GitHub" };
const sourceStatus: Record<WebSourceStatus, string> = {
  readable: "Readable", reachable: "Needs readability check", unreachable: "Couldn’t reach",
  blocked: "Blocked", unsupported: "Unsupported content", empty: "No readable text",
};

function DraftDetails({ draft, preview }: RoutineDraftPreview) {
  return (
    <>
      <dl className="routine-draft-details">
        <dt>Schedule</dt>
        <dd>{draft.schedule.weekdays.map((day) => days[day - 1]!.slice(0, 3)).join(", ")} · {draft.schedule.localTime} · {draft.timeZone}</dd>
        {draft.instructions && <><dt>Report</dt><dd>{draft.instructions}</dd></>}
        {draft.sourceIds.length > 0 && <><dt>Connected sources</dt><dd>{draft.sourceIds.map((source) => sources[source]).join(", ")}</dd></>}
        {!!draft.webSources?.length && <>
          <dt>Web sources</dt>
          <dd><ul className="routine-draft-web-list">
            {draft.webSources.map(({ url, verification }) => {
              const safe = routineSourceUrl(url);
              const status = verification?.status;
              return <li key={url}>
                {safe && status !== "blocked"
                  ? <a href={safe} target="_blank" rel="noreferrer">{safe}</a> : <span>{url}</span>}
                <span className="routine-draft-source-status" data-status={status}>
                  {status ? sourceStatus[status] : "Unchecked"}
                </span>
              </li>;
            })}
          </ul></dd>
        </>}
        <dt>Upcoming</dt>
        <dd><ul>{preview.upcoming.map((instant) =>
          <li key={instant}><time dateTime={instant}>{occurrenceLabel(instant, preview.timeZone)}</time></li>)}</ul></dd>
      </dl>
      {!preview.canEnable && <p className="routine-draft-note">
        Enablement requires a readable web source or a connected integration.
        {draft.sourceIds.length > 0 && <> <Link to="/settings/connections">Connections</Link></>}
      </p>}
    </>
  );
}

type DraftEdit = Pick<RoutineDraftPreview, "draft" | "revision">;

export function RoutineDraftCard({ threadId, entryId }: { threadId: number; entryId: number }) {
  const query = routineDraftQuery(threadId, entryId);
  const { data, isError, refetch } = useQuery(query);
  const [editing, setEditing] = useState<DraftEdit>();
  const client = useQueryClient();
  const editButton = useRef<HTMLButtonElement>(null);

  function closeEditor() {
    setEditing(undefined);
    requestAnimationFrame(() => editButton.current?.focus());
  }

  const update = useMutation({
    mutationFn: ({ draft, revision }: DraftEdit) => updateRoutineDraft(threadId, entryId, draft, revision),
    onSuccess: (saved) => {
      client.setQueryData(query.queryKey, saved);
      closeEditor();
    },
  });

  const confirm = useMutation({
    mutationFn: ({ revision, version, enable }: { revision: number; version: string; enable: boolean }) =>
      confirmRoutineDraft(threadId, entryId, revision, version, enable),
    onSuccess: (routine) => {
      client.setQueryData(query.queryKey, (current) => current && { ...current, savedRoutine: { id: routine.id, status: routine.status } });
      client.setQueryData(routineQuery(routine.id).queryKey, routine);
      void client.invalidateQueries({ queryKey: routinesQuery.queryKey });
    },
    onError: () => { void refetch(); },
  });

  function edit(draft: RoutineDraft) {
    setEditing((previous) => previous && { ...previous, draft });
    update.reset();
  }

  if (!data) return <p role={isError ? "alert" : "status"}>
    {isError ? <>Couldn’t load the routine draft. <button type="button" onClick={() => void refetch()}>Try again</button></> : "Loading routine draft…"}
  </p>;

  const draft = editing?.draft;
  const webSources = draft?.webSources ?? [];
  const hasSources = !!draft?.sourceIds.length || webSources.length > 0;
  const validUrls = webSources.every(({ url }) => !!routineSourceUrl(url));
  return (
    <section className="routine-draft-card" aria-label="Routine draft">
      <header className="routine-draft-header">
        <CalendarDays aria-hidden="true" />
        <div>
          <p className="routine-draft-label">Routine draft</p>
          <h3>{data.draft.name}</h3>
        </div>
        {!editing && !data.savedRoutine && <button disabled={confirm.isPending} ref={editButton} className="routine-secondary" type="button" onClick={() => {
          update.reset();
          setEditing({ draft: data.draft, revision: data.revision });
        }}><Pencil aria-hidden="true" /> Edit draft</button>}
      </header>
      {draft && editing ? (
        <form className="routine-draft-form" onSubmit={(event) => {
          event.preventDefault();
          if (!update.isPending && draft.schedule.weekdays.length && hasSources && validUrls) update.mutate(editing);
        }}>
          <fieldset className="routine-draft-fields" disabled={update.isPending}>
            <label>Name<input autoFocus required maxLength={routineNameLimit} value={draft.name}
              onChange={(event) => edit({ ...draft, name: event.target.value })} /></label>
            <label>Local time<input type="time" required value={draft.schedule.localTime}
              onChange={(event) => edit({ ...draft, schedule: { ...draft.schedule, localTime: event.target.value } })} /></label>
            <label>Time zone<input required maxLength={100} value={draft.timeZone}
              onChange={(event) => edit({ ...draft, timeZone: event.target.value })} /></label>
            <label className="routine-draft-instructions">What to report<textarea rows={2} maxLength={maxRoutineInstructions}
              value={draft.instructions ?? ""} onChange={(event) => edit({ ...draft, instructions: event.target.value })} /></label>
          </fieldset>
          <fieldset disabled={update.isPending}>
            <legend>Days</legend>
            <div className="routine-days">
              {days.map((name, index) => {
                const day = index + 1;
                const selected = draft.schedule.weekdays.includes(day);
                return <label key={name}>
                  <input type="checkbox" aria-label={name} checked={selected} onChange={() => edit({
                    ...draft, schedule: { ...draft.schedule, weekdays: selected
                      ? draft.schedule.weekdays.filter((value) => value !== day) : [...draft.schedule.weekdays, day] },
                  })} />
                  {name.slice(0, 3)}
                </label>;
              })}
            </div>
          </fieldset>
          <fieldset disabled={update.isPending}>
            <legend>Connected sources</legend>
            <div className="routine-days">
              {briefingSourceIds.map((source) => <label key={source}>
                <input type="checkbox" checked={draft.sourceIds.includes(source)} onChange={(event) => edit({
                  ...draft, sourceIds: event.target.checked ? [...draft.sourceIds, source]
                    : draft.sourceIds.filter((value) => value !== source),
                })} />
                {sources[source]}
              </label>)}
            </div>
          </fieldset>
          <fieldset className="routine-draft-web-fields" disabled={update.isPending}>
            <legend>Web sources</legend>
            {webSources.map(({ url }, index) => (
              <div className="routine-draft-web-edit" key={index}>
                <label className="sr-only" htmlFor={`source-${entryId}-${index}`}>Web source {index + 1}</label>
                <input id={`source-${entryId}-${index}`} type="url" required maxLength={maxRoutineSourceUrl}
                  placeholder="https://example.com/updates" value={url} onChange={(event) => edit({
                    ...draft, webSources: webSources.map((source, place) => place === index ? { url: event.target.value } : source),
                  })} />
                <button type="button" className="routine-secondary" aria-label={`Remove web source ${index + 1}`}
                  onClick={() => edit({ ...draft, webSources: webSources.filter((_, place) => place !== index) })}>Remove</button>
              </div>
            ))}
            {webSources.length < maxRoutineWebSources && <button type="button" className="routine-secondary"
              onClick={() => edit({ ...draft, webSources: [...webSources, { url: "" }] })}>Add web source</button>}
            {webSources.some(({ url }) => url.trim() && !routineSourceUrl(url)) &&
              <p className="routine-draft-note">Use a public HTTP or HTTPS URL.</p>}
          </fieldset>
          {update.isError && <p role="alert">{update.error.message}</p>}
          <div className="routine-actions">
            <button type="submit" className="briefing-button" disabled={update.isPending || !draft.schedule.weekdays.length ||
              !hasSources || !validUrls || !draft.name.trim() || !draft.timeZone.trim() || !draft.schedule.localTime}>{update.isPending ? "Checking preview…" : "Update preview"}</button>
            <button type="button" className="routine-secondary" disabled={update.isPending} onClick={() => {
              closeEditor();
              void refetch();
            }}>Cancel</button>
          </div>
        </form>
      ) : <>
        <DraftDetails {...data} />
        <div className="routine-actions">
          {data.savedRoutine ? <Link className="routine-secondary" to="/routines/$routineId"
            params={{ routineId: data.savedRoutine.id }}>Open routine</Link> : <>
            <button type="button" className="briefing-button" disabled={confirm.isPending || !data.preview.canEnable}
              onClick={() => confirm.mutate({ revision: data.revision, version: data.preview.version, enable: true })}>Create and enable</button>
            <button type="button" className="routine-secondary" disabled={confirm.isPending}
              onClick={() => confirm.mutate({ revision: data.revision, version: data.preview.version, enable: false })}>Save paused</button>
          </>}
        </div>
        {confirm.isPending && <p role="status">Saving routine…</p>}
        {data.savedRoutine && <p role="status">{data.savedRoutine.status === "enabled" ? "Routine enabled." : "Routine saved."}</p>}
        {confirm.isError && !data.savedRoutine && <p role="alert">{confirm.error.message}</p>}
      </>}
    </section>
  );
}
