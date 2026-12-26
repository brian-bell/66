import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useRef, useState } from "react";
import { briefingSourceIds, defaultBriefingSchedule, morningBriefingId, routineNameLimit, scheduleTimePattern,
  type BriefingSourceId, type BriefingRoutine, type Schedule, type SchedulePreview } from "../../../../shared/contracts/routine.ts";
import { createRoutine, morningRoutine, pauseSchedule, routineQuery, routinesQuery, saveSchedule, schedulePreview } from "../../api/routine.ts";
import { BriefingRunList, briefingStatusLabels } from "../activity/Activity.tsx";
import { RunBriefing } from "../briefing/RunBriefing.tsx";
import { occurrenceLabel } from "./occurrenceLabel.ts";

const states = { off: "Off", enabled: "Enabled", paused: "Paused" };
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const googleStatuses = {
  connected: "Connected",
  disconnected: "Connection required",
  reconnect: "Reconnect required",
  unconfigured: "OAuth setup required",
};

function NextRun({ routine }: { routine: BriefingRoutine }) {
  return <span>{routine.nextAt
    ? <>Next occurrence <time dateTime={routine.nextAt}>{occurrenceLabel(routine.nextAt, routine.timeZone)}</time></>
    : "No scheduled run"} · {routine.timeZone}</span>;
}

export function Routines() {
  const { data, isError, refetch } = useQuery(routinesQuery);
  const { data: morning } = useQuery(morningRoutine);
  const [creating, setCreating] = useState(false);

  return (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <div className="chat-content connections routines">
        <div className="briefing-heading">
          <h2>Routines</h2>
          {!creating && <button className="briefing-button" type="button" onClick={() => setCreating(true)}>New routine</button>}
        </div>
        {isError && <p role="alert">Couldn’t load routines. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
        {!data && !isError && <p role="status">Loading routines…</p>}
        {creating && <CreateRoutineForm timeZone={morning?.timeZone} onCancel={() => setCreating(false)} />}
        {data?.map((routine) => {
          const last = routine.recentRuns[0];
          return (
            <Link key={routine.id} to="/routines/$routineId" params={{ routineId: routine.id }} className="briefing-result routine-card">
              <div>
                <h3>{routine.name}</h3>
                <p>{states[routine.status]} · <NextRun routine={routine} /></p>
                {last && <p className="muted">Last run · {briefingStatusLabels[last.status]}</p>}
              </div>
              <ChevronRight aria-hidden="true" />
            </Link>
          );
        })}
      </div>
    </main>
  );
}

const routineRoute = getRouteApi("/routines/$routineId");
const sourceNames: Record<BriefingSourceId, string> = { calendar: "Calendar", gmail: "Gmail", github: "GitHub" };

export function RoutineDetail() {
  const { routineId } = routineRoute.useParams();
  const { data, isError, refetch } = useQuery(routineQuery(routineId));
  return (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <div className="chat-content connections routines">
        <Link to="/routines" className="routine-back">Routines</Link>
        <h2>{data?.name ?? "Routine"}</h2>
        {isError && <p role="alert">Couldn’t load the routine. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
        {!data && !isError && <p role="status">Loading routine…</p>}
        {data && <ScheduleForm key={data.id} routine={data} />}
      </div>
    </main>
  );
}

function CreateRoutineForm({ timeZone, onCancel }: { timeZone?: string; onCancel: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const pending = useRef<{ id: string; fingerprint: string }>(undefined);
  const [sourceIds, setSourceIds] = useState<BriefingSourceId[]>([...briefingSourceIds]);
  const save = useMutation({
    mutationFn: createRoutine,
    onSuccess: (routine) => {
      client.setQueryData(routineQuery(routine.id).queryKey, routine);
      void client.invalidateQueries({ queryKey: routinesQuery.queryKey });
      void navigate({ to: "/routines/$routineId", params: { routineId: routine.id } });
    },
  });
  return (
    <form className="briefing-result routine-card connection-form routine-create" onSubmit={(event) => {
      event.preventDefault();
      if (save.isPending || !sourceIds.length) return;
      const values = new FormData(event.currentTarget);
      const fields = {
        name: String(values.get("name")).trim(),
        timeZone: String(values.get("timeZone")).trim(),
        schedule: defaultBriefingSchedule,
        sourceIds,
      };
      const fingerprint = JSON.stringify(fields);
      if (pending.current?.fingerprint !== fingerprint) pending.current = { id: crypto.randomUUID(), fingerprint };
      save.mutate({ ...fields, requestId: pending.current.id });
    }}>
      <h3>New briefing routine</h3>
      <fieldset className="routine-create-fields" disabled={save.isPending}>
        <label htmlFor="new-routine-name">Name</label>
        <input id="new-routine-name" name="name" autoFocus required maxLength={routineNameLimit} />
        <label htmlFor="new-routine-zone">Time zone</label>
        <input id="new-routine-zone" name="timeZone" required maxLength={100}
          defaultValue={timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} />
      </fieldset>
      <fieldset disabled={save.isPending}>
        <legend>Sources</legend>
        <div className="routine-days">
          {briefingSourceIds.map((id) => <label key={id}>
            <input type="checkbox" checked={sourceIds.includes(id)} onChange={(event) => setSourceIds(
              event.target.checked ? [...sourceIds, id] : sourceIds.filter((source) => source !== id))} />
            {sourceNames[id]}
          </label>)}
        </div>
      </fieldset>
      <p className="muted">New routines have a weekday 8 AM schedule. You can edit it after saving.</p>
      <div className="routine-actions">
        <button type="submit" className="briefing-button" disabled={save.isPending || sourceIds.length === 0}>Save routine</button>
        <button type="button" className="routine-secondary" disabled={save.isPending} onClick={onCancel}>Cancel</button>
      </div>
      {save.isError && <p role="alert">{save.error.message}</p>}
    </form>
  );
}

function Preview({ preview, routine }: { preview: SchedulePreview; routine: BriefingRoutine }) {
  const { calendar, gmail, github } = preview.sources;
  const githubStatus = github.credentials === "invalid" ? "Check app credentials"
    : github.credentials === "missing" ? "GitHub App setup required"
      : !github.login ? "Set a GitHub username" : "App configured";
  return (
    <div className="routine-preview">
      <section aria-labelledby="upcoming-heading">
        <h3 id="upcoming-heading">Upcoming dates</h3>
        <ol>
          {preview.upcoming.map((instant) =>
            <li key={instant}><time dateTime={instant}>{occurrenceLabel(instant, preview.timeZone)}</time></li>)}
        </ol>
      </section>
      <section aria-labelledby="routine-sources">
        <h3 id="routine-sources">Sources and delivery</h3>
        <dl>
          {routine.sourceIds.includes("calendar") && <>
            <dt>Calendar · {googleStatuses[calendar.google]}</dt>
            <dd>{calendar.calendarIds.join(", ")}</dd>
          </>}
          {routine.sourceIds.includes("gmail") && <>
            <dt>Gmail · {googleStatuses[gmail.google]}</dt>
            <dd><code>{gmail.query}</code></dd>
          </>}
          {routine.sourceIds.includes("github") && <>
            <dt>GitHub · {githubStatus}</dt>
            <dd>{github.login && <>Review requests for {github.login}{github.teams.length > 0 && ` and ${github.teams.join(", ")}`}. </>}
              Repositories accessible to the GitHub App for your account.</dd>
          </>}
          {routine.instructions && <><dt>Report</dt><dd>{routine.instructions}</dd></>}
          {!!routine.webSources?.length && <><dt>Web sources</dt><dd>
            <ul>{routine.webSources.map(({ url }) => <li key={url}>{url}</li>)}</ul>
          </dd></>}
          <dt>Permissions</dt>
          <dd>Read-only access to the selected sources.</dd>
          <dt>Delivery</dt>
          <dd>{routine.name} conversation in Chat</dd>
        </dl>
        <Link to="/settings/connections">{routine.id === morningBriefingId ? "Edit connections and time zone" : "Edit connections"}</Link>
        {!preview.canEnable && <p>Enablement requires a readable web source or a connected integration.</p>}
      </section>
    </div>
  );
}

function ScheduleForm({ routine }: { routine: BriefingRoutine }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<Schedule>();
  const [notice, setNotice] = useState("");
  const schedule = draft ?? routine.schedule;
  const valid = schedule.weekdays.length > 0 && new RegExp(scheduleTimePattern).test(schedule.localTime);
  const changed = JSON.stringify(schedule.weekdays) !== JSON.stringify(routine.schedule.weekdays)
    || schedule.localTime !== routine.schedule.localTime;
  const preview = useQuery({ ...schedulePreview(routine.id, schedule, routine.revision), enabled: valid });
  const save = useMutation({
    mutationFn: (action: "save" | "enable" | "pause") => {
      if (action === "pause") return pauseSchedule(routine.id, routine.revision);
      return saveSchedule(routine.id, schedule, preview.data!.version, action === "enable");
    },
    onSuccess: (next, action) => {
      client.setQueryData(routineQuery(routine.id).queryKey, next);
      void client.invalidateQueries({ queryKey: routinesQuery.queryKey });
      if (action !== "pause") setDraft(undefined);
      setNotice(action === "pause" ? "Schedule paused." : action === "enable" ? "Schedule enabled." : "Schedule saved.");
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: routineQuery(routine.id).queryKey });
      void client.invalidateQueries({ queryKey: ["schedule-preview"] });
    },
  });

  function edit(next: Schedule) {
    setDraft(next);
    setNotice("");
    save.reset();
  }

  function toggleDay(day: number) {
    const days = schedule.weekdays;
    edit({ ...schedule, weekdays: days.includes(day) ? days.filter((value) => value !== day) : [...days, day].sort((a, b) => a - b) });
  }

  const canSave = valid && Boolean(preview.data) && !preview.isError && !preview.isFetching && !save.isPending;
  return (
    <>
      <section className="briefing-result routine-card" aria-label="Current schedule">
        <div>
          <h3>{states[routine.status]}</h3>
          <p className="muted"><NextRun routine={routine} /></p>
          {routine.status === "enabled" && <p className="muted">66 checks for missed runs when the host wakes up.</p>}
        </div>
        <RunBriefing routineId={routine.id} label="Run once" />
      </section>
      <form className="briefing-result routine-card routine-form" onSubmit={(event) => {
        event.preventDefault();
        if (canSave && (changed || routine.revision === 0)) save.mutate("save");
      }}>
        <fieldset disabled={save.isPending}>
          <legend>Days</legend>
          <div className="routine-days">
            {weekdays.map((name, index) => <label key={name}>
              <input type="checkbox" checked={schedule.weekdays.includes(index + 1)} onChange={() => toggleDay(index + 1)} />
              <span aria-hidden="true">{name.slice(0, 3)}</span><span className="sr-only">{name}</span>
            </label>)}
          </div>
          <label htmlFor="routine-time">Local time · {routine.timeZone}</label>
          <input id="routine-time" type="time" value={schedule.localTime} required
            onChange={(event) => edit({ ...schedule, localTime: event.target.value })} />
        </fieldset>
        {!valid && <p role="status">Choose at least one day and enter a local time.</p>}
        {valid && preview.isPending && <p role="status">Calculating upcoming dates…</p>}
        {preview.isError && <p role="alert">Couldn’t load the preview. <button type="button" onClick={() => void preview.refetch()}>Try again</button></p>}
        {valid && preview.data && <Preview preview={preview.data} routine={routine} />}
        <div className="routine-actions">
          <button className="briefing-button" type="submit" disabled={!canSave || (!changed && routine.revision > 0)}>
            {routine.revision === 0 ? "Save schedule" : "Save changes"}
          </button>
          {routine.status === "enabled"
            ? <button type="button" className="routine-secondary" disabled={save.isPending} onClick={() => {
              setNotice("");
              save.mutate("pause");
            }}>Pause schedule</button>
            : <button type="button" className="routine-secondary" disabled={!canSave || !preview.data?.canEnable || changed || routine.revision === 0}
              onClick={() => {
                setNotice("");
                save.mutate("enable");
              }}>{routine.status === "paused" ? "Resume schedule" : "Enable schedule"}</button>}
        </div>
        {notice && <p role="status">{notice}</p>}
        {save.isError && <p role="alert">{save.error.message}</p>}
      </form>
      <section aria-labelledby="recent-routine-runs">
        <div className="briefing-heading">
          <h3 id="recent-routine-runs">Recent runs</h3>
          {routine.conversationId !== null && <Link to="/chat/$threadId" params={{ threadId: String(routine.conversationId) }}>
            Open conversation
          </Link>}
        </div>
        {routine.recentRuns.length ? <BriefingRunList runs={routine.recentRuns} /> : <p className="muted">No runs yet.</p>}
      </section>
    </>
  );
}
