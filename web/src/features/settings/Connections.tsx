import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import type { FormEvent } from "react";
import { maxGmailQueryLength, type CalendarSettings, type GmailSettings } from "../../../../shared/contracts/briefing.ts";
import { calendarSettings, connectGmail, connectGoogle, gmailSettings, saveCalendarSettings, saveGmailSettings } from "../../api/briefing.ts";
import { morningRoutine, routinesQuery } from "../../api/routine.ts";
import { occurrenceLabel } from "../routines/occurrenceLabel.ts";
import { GitHubConnection } from "./GitHubConnection.tsx";

const connectionLabels = {
  unconfigured: "OAuth credentials required",
  disconnected: "Ready to connect",
  connected: "Connected",
  reconnect: "Reconnect required",
};

function CalendarForm({ settings }: { settings: CalendarSettings }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: saveCalendarSettings,
    networkMode: "always",
    onSuccess: (next) => {
      client.setQueryData(calendarSettings.queryKey, next);
      void client.invalidateQueries({ queryKey: morningRoutine.queryKey });
      void client.invalidateQueries({ queryKey: routinesQuery.queryKey });
    },
  });

  function savePreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const ids = String(fields.get("calendarIds") ?? "").split(/\r?\n/).map((id) => id.trim()).filter(Boolean);
    save.mutate({ calendarIds: ids, timeZone: String(fields.get("timeZone") ?? "").trim() });
  }

  return (
    <form className="connection-form" onSubmit={savePreferences}>
      <label htmlFor="calendar-ids">Calendar IDs</label>
      <textarea id="calendar-ids" name="calendarIds" defaultValue={settings.calendarIds.join("\n")} rows={3} required
        aria-describedby="calendar-ids-help" />
      <p id="calendar-ids-help" className="muted">Enter one ID per line. Use primary for your main calendar.</p>
      <label htmlFor="briefing-time-zone">Briefing time zone</label>
      <input id="briefing-time-zone" name="timeZone" defaultValue={settings.timeZone} required placeholder="America/New_York" />
      <button className="briefing-button" type="submit" disabled={save.isPending}>Save settings</button>
      {save.isSuccess && <p role="status">Settings saved.</p>}
      {save.isError && <p role="alert">Couldn’t save settings. Check the calendar IDs and time zone.</p>}
    </form>
  );
}

function GmailForm({ settings }: { settings: GmailSettings }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: saveGmailSettings,
    networkMode: "always",
    onSuccess: (next) => client.setQueryData(gmailSettings.queryKey, next),
  });
  function saveQuery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate(String(new FormData(event.currentTarget).get("query") ?? "").trim());
  }
  return (
    <form className="connection-form" onSubmit={saveQuery}>
      <label htmlFor="gmail-query">Gmail search query</label>
      <textarea id="gmail-query" name="query" defaultValue={settings.query} required rows={2}
        maxLength={maxGmailQueryLength} aria-describedby="gmail-query-help" />
      <p id="gmail-query-help" className="muted">66 checks this search for conversations you may want to reply to.</p>
      <button className="briefing-button" type="submit" disabled={save.isPending}>Save Gmail search</button>
      {save.isSuccess && <p role="status">Gmail search saved.</p>}
      {save.isError && <p role="alert">Couldn’t save the Gmail search. Enter a search query and try again.</p>}
    </form>
  );
}

function GmailConnection({ outcome }: { outcome: string | null }) {
  const { data: settings, isError, refetch } = useQuery(gmailSettings);
  const connect = useMutation({
    mutationFn: connectGmail,
    networkMode: "always",
    onSuccess: ({ url }) => window.location.assign(url),
  });
  return (
    <section className="briefing-result" aria-labelledby="gmail-connection">
      <div className="briefing-heading">
        <div><h3 id="gmail-connection">Gmail</h3>{settings && <p className="muted">{connectionLabels[settings.google]}</p>}</div>
        {settings && settings.google !== "unconfigured" && (
          <button className="briefing-button" type="button" disabled={connect.isPending || connect.isSuccess}
            onClick={() => connect.mutate()}>
            {settings.google === "disconnected" ? "Connect Gmail" : "Reconnect Gmail"}
          </button>
        )}
      </div>
      {isError && <p role="alert">Couldn’t load Gmail settings. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
      {settings?.google === "unconfigured" && <p>Gmail uses the Google OAuth credentials configured for 66.</p>}
      {outcome === "cancelled" && <p role="status">Gmail connection cancelled.</p>}
      {(outcome === "failed" || connect.isError) && <p role="alert">Couldn’t connect Gmail. Try again.</p>}
      {settings && <GmailForm settings={settings} />}
    </section>
  );
}

export function Connections() {
  const { data: settings, isError, refetch } = useQuery(calendarSettings);
  const { data: routine } = useQuery(morningRoutine);
  const search = useLocation({ select: (location) => location.searchStr });
  const params = new URLSearchParams(search);
  const gmailOutcome = params.get("service") === "gmail" ? params.get("google") : null;
  const outcome = params.get("service") === "gmail" ? null : params.get("google");
  const connect = useMutation({
    mutationFn: connectGoogle,
    networkMode: "always",
    onSuccess: ({ url }) => window.location.assign(url),
  });

  return (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <div className="chat-content connections">
        <h2>Connections</h2>
        {routine?.status === "enabled" && <div className="briefing-summary">
          <div>
            <p>Morning briefing is enabled. Saving changes here updates its sources. Changing the time zone also moves the next occurrence.</p>
            {routine.nextAt && <p>Next occurrence <time dateTime={routine.nextAt}>
              {occurrenceLabel(routine.nextAt, routine.timeZone)}
            </time> · {routine.timeZone}</p>}
          </div>
        </div>}
        {isError && <p role="alert">Couldn’t load connections. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
        {settings && (
          <section className="briefing-result" aria-labelledby="calendar-connection">
            <div className="briefing-heading">
              <div><h3 id="calendar-connection">Google Calendar</h3><p className="muted">{connectionLabels[settings.google]}</p></div>
              {settings.google !== "unconfigured" && (
                <button className="briefing-button" type="button" disabled={connect.isPending || connect.isSuccess}
                  onClick={() => connect.mutate()}>
                  {settings.google === "disconnected" ? "Connect Google" : "Reconnect Google"}
                </button>
              )}
            </div>
            {settings.google === "unconfigured" && (
              <p>Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the 66 environment file and restart the service.</p>
            )}
            {outcome === "cancelled" && <p role="status">Google connection cancelled.</p>}
            {(outcome === "failed" || connect.isError) && <p role="alert">Couldn’t connect Google Calendar. Try again.</p>}
            <CalendarForm settings={settings} />
          </section>
        )}
        <GmailConnection outcome={gmailOutcome} />
        <GitHubConnection />
      </div>
    </main>
  );
}
