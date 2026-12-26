import { routineSourceUrl, type WebBriefingPage } from "../../../../shared/contracts/routine-web.ts";
import { Link } from "@tanstack/react-router";
import { Globe, CalendarDays, ChevronDown, History, Sparkles } from "lucide-react";
import type { BriefingReference, BriefingRun, CalendarEvent, CalendarResult } from "../../../../shared/contracts/briefing.ts";
import { Banner } from "../../components/ui/Banner.tsx";
import { blackAndGold } from "../../themes/black-and-gold/theme.ts";
import { BriefingSource } from "./BriefingSource.tsx";
import { GmailInbox } from "./GmailInbox.tsx";
import { GitHubReviews } from "./GitHubReviews.tsx";
import { RunBriefing } from "./RunBriefing.tsx";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" });

export function briefingLabel({ requestedAt, timeZone }: BriefingReference) {
  return new Date(requestedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone });
}

function eventTime(event: CalendarEvent, formatter: Intl.DateTimeFormat) {
  return event.allDay ? "All day" : formatter.formatRange(new Date(event.start), new Date(event.end));
}

function CalendarAgenda({ result, timeZone }: { result: CalendarResult; timeZone: string }) {
  const formatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone });
  const next = result.events.find((event) => event.id === result.nextEventId);
  const conflicts = new Set(result.conflictIds);
  const issues = result.coverage.filter((item) => item.status !== "available");
  const summary = result.status === "unavailable" ? "Unavailable"
    : result.status === "partial" ? "Some calendars couldn’t be checked"
    : result.events.length ? `${result.events.length} ${result.events.length === 1 ? "event" : "events"}` : "No events";

  return (
    <BriefingSource icon={CalendarDays} name="Calendar" status={summary}>
      {result.reason === "unconfigured" || result.reason === "connect" ? (
        <p><Link to="/settings/connections">Open Connections</Link> to {result.reason === "connect" ? "connect Google Calendar" : "see Google OAuth setup"}.</p>
      ) : result.status === "unavailable" && <p>Google Calendar couldn’t be reached or the selected calendars are unavailable.</p>}
      {next && <p className="briefing-next">Next · {formatter.format(new Date(next.start))} · {next.title}</p>}
      {result.events.length > 0 && (
        <ul className="agenda">
          {result.events.map((event) => (
            <li key={event.id}>
              <span className="muted">{eventTime(event, formatter)}</span>
              <div>
                {event.url ? <a href={event.url} target="_blank" rel="noreferrer">{event.title}</a> : event.title}
                {conflicts.has(event.id) && <small className="agenda-conflict">Overlaps another event</small>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {issues.length > 0 && result.reason !== "connect" && result.reason !== "unconfigured" && (
        <ul className="briefing-issues">
          {issues.map(({ calendarId, status }) => (
            <li key={calendarId}>{calendarId} · {status === "incomplete" ? "Partial results" : "Unavailable"}</li>
          ))}
        </ul>
      )}
    </BriefingSource>
  );
}

function WebPage({ page }: { page: WebBriefingPage }) {
  const link = routineSourceUrl(page.url);
  const label = page.title || page.url;
  return <>
    {link && page.reason !== "blocked" ? <a href={link} target="_blank" rel="noreferrer">{label}</a> : label}
    {page.publishedAt && <small> · Published {page.publishedAt.slice(0, 10)}</small>}
    {page.excerptTruncated && <small className="muted"> · Excerpt shortened</small>}
    {page.status === "unavailable" && <p className="muted">{
      page.reason === "blocked" ? "Blocked" : page.reason === "unsupported" ? "Unsupported content"
        : page.reason === "empty" ? "No readable text" : "Couldn’t reach this source"
    }</p>}
  </>;
}

function WebBriefingResults({ pages }: { pages: NonNullable<BriefingRun["web"]> }) {
  const unavailable = pages.filter(({ status }) => status === "unavailable").length;
  const articleUnavailable = pages.some(({ articles }) => articles?.some(({ status }) => status === "unavailable"));
  const label = unavailable === pages.length ? "Unavailable" : unavailable || articleUnavailable ? "Partial results" : `${pages.length} checked`;
  return (
    <BriefingSource icon={Globe} name="Web sources" status={label}>
      <ul className="briefing-items">
        {pages.map((page) => <li key={page.url}>
          <WebPage page={page} />
          {page.articles?.length ? <ul>{page.articles.map((article) => <li key={article.url}>
            <WebPage page={article} />
          </li>)}</ul> : null}
        </li>)}
      </ul>
    </BriefingSource>
  );
}

function BriefingResult({ run }: { run: BriefingRun }) {
  const notice = run.status === "interrupted" ? "This briefing was interrupted. Run it again to check your sources."
    : run.status === "failed" ? "66 couldn’t finish this briefing. Run it again to check your sources." : undefined;
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      {run.status === "completed" && run.summary?.status === "pending" && <p role="status">Writing briefing summary…</p>}
      {run.status === "completed" && run.summary?.status === "failed" && <p role="status">AI summary unavailable.</p>}
      {run.status === "completed" && run.summary?.status === "ready" &&
        <div className="briefing-summary">
          <Sparkles aria-hidden="true" />
          <p aria-label="AI briefing summary">{run.summary.text}</p>
        </div>}
      {run.calendar?.reason === "excluded" ? null : run.calendar ? <CalendarAgenda result={run.calendar} timeZone={run.timeZone} />
        : run.status === "running" && (run.sourceIds?.includes("calendar") ?? true) && <p role="status">Checking Calendar…</p>}
      {run.gmail ? <GmailInbox key={run.requestId} requestId={run.requestId} result={run.gmail} timeZone={run.timeZone} />
        : run.status === "running" && (run.sourceIds?.includes("gmail") ?? true) && <p role="status">Checking Gmail…</p>}
      {run.github ? <GitHubReviews result={run.github} />
        : run.status === "running" && (run.sourceIds?.includes("github") ?? true) && <p role="status">Checking GitHub…</p>}
      {run.web?.length ? <WebBriefingResults pages={run.web} />
        : run.web && run.status === "running" && <p role="status">Checking web sources…</p>}
    </>
  );
}

export function Briefing({ title, routineId, runs, isError, retry, onSelect, linkedRun, linkedError, linkedLoading, retryLinked }: {
  title: string;
  routineId?: string;
  runs?: BriefingRun[];
  isError: boolean;
  retry: () => void;
  onSelect: (run: BriefingReference) => void;
  linkedRun?: BriefingRun;
  linkedError: boolean;
  linkedLoading: boolean;
  retryLinked: () => void;
}) {
  const featured = linkedRun ?? (linkedLoading || linkedError ? undefined : runs?.[0]);
  const otherRuns = runs?.filter(({ requestId }) => requestId !== featured?.requestId) ?? [];

  return (
    <section className="briefing" aria-label={title}>
      <div className="briefing-heading">
        <h2>{title}</h2>
        <RunBriefing routineId={routineId} />
      </div>
      {isError && <p role="alert">Couldn’t load briefings. <button type="button" onClick={retry}>Try again</button></p>}
      {linkedLoading && <p role="status">Loading saved briefing…</p>}
      {linkedError && <p role="alert">Couldn’t load the saved briefing. <button type="button" onClick={retryLinked}>Try again</button></p>}
      {featured && (
        <article className="briefing-result">
          <Banner artwork={blackAndGold.banner} />
          <div className="briefing-body">
            <p className="briefing-date muted"><time dateTime={featured.date}>{dateFormat.format(new Date(featured.date))}</time> · {featured.timeZone}</p>
            <h3>Good morning.</h3>
            <BriefingResult key={featured.requestId} run={featured} />
          </div>
        </article>
      )}
      {otherRuns.length > 0 && (
        <details className="briefing-history">
          <summary><History aria-hidden="true" /><span>{linkedRun ? "Other briefings" : "Earlier briefings"}</span><ChevronDown className="disclosure-chevron" aria-hidden="true" /></summary>
          {otherRuns.map((run) => (
            <details key={run.requestId} className="briefing-result">
              <summary><span>{briefingLabel(run)} · {run.timeZone}</span><ChevronDown className="disclosure-chevron" aria-hidden="true" /></summary>
              <div className="briefing-body">
                <BriefingResult run={run} />
                {run.status === "completed" && <button className="briefing-button follow-up-button" type="button"
                  onClick={() => onSelect({ requestId: run.requestId, requestedAt: run.requestedAt, timeZone: run.timeZone })}>
                  Ask about this briefing
                </button>}
              </div>
            </details>
          ))}
        </details>
      )}
    </section>
  );
}
