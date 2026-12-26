import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { BriefingActivity } from "../../../../shared/contracts/activity.ts";
import { briefingActivity } from "../../api/briefing.ts";
import { briefingLabel } from "../briefing/Briefing.tsx";

export const briefingStatusLabels: Record<BriefingActivity["status"], string> = {
  running: "Running",
  succeeded: "Succeeded",
  partial: "Partial",
  failed: "Failed",
  interrupted: "Interrupted",
};

export function Activity() {
  const { data, isError, refetch } = useQuery(briefingActivity);

  return (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <section className="chat-content" aria-labelledby="activity-heading">
        <h2 id="activity-heading" className="activity-heading">Activity</h2>
        {isError && <p role="alert">
          Couldn’t {data ? "refresh" : "load"} activity. <button type="button" onClick={() => void refetch()}>Try again</button>
        </p>}
        {!data && !isError && <p role="status">Loading activity…</p>}
        {data?.length === 0 && <p className="muted">Briefing runs will appear here.</p>}
        {data && data.length > 0 && <BriefingRunList runs={data} />}
      </section>
    </main>
  );
}

export function BriefingRunList({ runs }: { runs: BriefingActivity[] }) {
  return (
    <ol className="activity-list" aria-label="Briefing runs">
      {runs.map((run) => (
        <li key={run.requestId}>
          <div>
            <p className="activity-name">Morning briefing</p>
            <p className="muted"><time dateTime={run.requestedAt}>{briefingLabel(run)}</time> · Manual</p>
            <p role="status">{briefingStatusLabels[run.status]}{run.reason && ` · ${run.reason}`}</p>
          </div>
          <Link to="/chat/$threadId" params={{ threadId: String(run.conversationId) }}
            search={{ briefing: run.requestId }} aria-label={`${run.status === "running" ? "Open run" : "Open result"} for briefing from ${briefingLabel(run)}`}>
            {run.status === "running" ? "Open run" : "Open result"}
          </Link>
        </li>
      ))}
    </ol>
  );
}
