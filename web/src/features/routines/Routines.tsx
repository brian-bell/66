import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { morningBriefingId, scheduleTimePattern, type MorningRoutine, type Schedule, type SchedulePreview } from "../../../../shared/contracts/routine.ts";
import { morningRoutine, pauseSchedule, saveSchedule, schedulePreview } from "../../api/routine.ts";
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

function NextRun({ routine }: { routine: MorningRoutine }) {
  return <span>{routine.nextAt
    ? <>Next occurrence <time dateTime={routine.nextAt}>{occurrenceLabel(routine.nextAt, routine.timeZone)}</time></>
    : "No scheduled run"} · {routine.timeZone}</span>;
}

function RoutinePage({ detail }: { detail: boolean }) {
  const { data, isError, refetch } = useQuery(morningRoutine);
  const last = data?.recentRuns[0];

  return (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <div className="chat-content connections routines">
        {detail && <Link to="/routines" className="routine-back">Routines</Link>}
        <h2>{detail ? "Morning briefing" : "Routines"}</h2>
        {isError && <p role="alert">Couldn’t load routines. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
        {!data && !isError && <p role="status">Loading routines…</p>}
        {data && (detail ? <ScheduleForm routine={data} /> :
          <Link to="/routines/$routineId" params={{ routineId: morningBriefingId }} className="briefing-result routine-card">
            <div>
              <h3>Morning briefing</h3>
              <p>{states[data.status]} · <NextRun routine={data} /></p>
              {last && <p className="muted">Last run · {briefingStatusLabels[last.status]}</p>}
            </div>
            <ChevronRight aria-hidden="true" />
          </Link>)}
      </div>
    </main>
  );
}

export function Routines() {
  return <RoutinePage detail={false} />;
}

export function MorningBriefingRoutine() {
  return <RoutinePage detail />;
}

function Preview({ preview }: { preview: SchedulePreview }) {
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
          <dt>Calendar · {googleStatuses[calendar.google]}</dt>
          <dd>{calendar.calendarIds.join(", ")}</dd>
          <dt>Gmail · {googleStatuses[gmail.google]}</dt>
          <dd><code>{gmail.query}</code></dd>
          <dt>GitHub · {githubStatus}</dt>
          <dd>{github.login && <>Review requests for {github.login}{github.teams.length > 0 && ` and ${github.teams.join(", ")}`}. </>}
            Repositories accessible to the GitHub App for your account.</dd>
          <dt>Permissions</dt>
          <dd>Read-only access to calendar events, Gmail messages and GitHub pull requests.</dd>
          <dt>Delivery</dt>
          <dd>Morning briefing conversation in Chat</dd>
        </dl>
        <Link to="/settings/connections">Edit connections and time zone</Link>
        {!preview.canEnable && <p>Connect a briefing source before enabling the schedule.</p>}
      </section>
    </div>
  );
}

function ScheduleForm({ routine }: { routine: MorningRoutine }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<Schedule>();
  const [notice, setNotice] = useState("");
  const schedule = draft ?? routine.schedule;
  const valid = schedule.weekdays.length > 0 && new RegExp(scheduleTimePattern).test(schedule.localTime);
  const changed = JSON.stringify(schedule.weekdays) !== JSON.stringify(routine.schedule.weekdays)
    || schedule.localTime !== routine.schedule.localTime;
  const preview = useQuery({ ...schedulePreview(schedule, routine.revision), enabled: valid });
  const save = useMutation({
    mutationFn: (action: "save" | "enable" | "pause") => {
      if (action === "pause") return pauseSchedule(routine.revision);
      return saveSchedule(schedule, preview.data!.version, action === "enable");
    },
    onSuccess: (next, action) => {
      client.setQueryData(morningRoutine.queryKey, next);
      if (action !== "pause") setDraft(undefined);
      setNotice(action === "pause" ? "Schedule paused." : action === "enable" ? "Schedule enabled." : "Schedule saved.");
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: morningRoutine.queryKey });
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
        <RunBriefing label="Run once" />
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
        {valid && preview.data && <Preview preview={preview.data} />}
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
