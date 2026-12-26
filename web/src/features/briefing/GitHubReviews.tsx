import { Link } from "@tanstack/react-router";
import { GitPullRequest } from "lucide-react";
import type { GitHubResult } from "../../../../shared/contracts/briefing.ts";
import { BriefingSource } from "./BriefingSource.tsx";

const reasons = {
  installation: "App installation unavailable",
  credentials: "GitHub rejected the credentials",
  permissions: "Repository access unavailable",
  rate_limited: "GitHub rate limit reached",
  timeout: "GitHub check timed out",
  unavailable: "Couldn’t read pull requests",
};

export function GitHubReviews({ result }: { result: GitHubResult }) {
  const count = result.reviews.length;
  const countLabel = count === 1 ? "1 review request" : `${count} review requests`;
  const issues = result.coverage.filter(({ status }) => status !== "available");
  const checked = result.coverage.length - issues.length;
  const needsConnection = result.reason === "setup" || result.reason === "credentials" || result.reason === "installation";
  const summary = result.reason === "setup" ? "GitHub setup required"
    : result.status === "unavailable" ? "Unavailable"
    : result.status === "partial" ? "Partial results"
    : !result.coverage.length ? "No accessible repositories"
    : count ? countLabel : "No review requests";

  return (
    <BriefingSource icon={GitPullRequest} name="GitHub" status={summary}>
      {needsConnection && <p><Link to="/settings/connections">Open Connections</Link> to check the GitHub App and the account it’s installed on.</p>}
      {result.reason && result.reason !== "setup" && <p>{reasons[result.reason]}</p>}
      {result.coverage.length > 0 && <p className="muted">
        {checked === result.coverage.length
          ? `${checked} ${checked === 1 ? "repository" : "repositories"} checked`
          : `${checked} of ${result.coverage.length} discovered repositories fully checked`}
      </p>}
      {count > 0 && (
        <ul className="briefing-items">
          {result.reviews.map((review) => (
            <li key={`${review.repository}#${review.number}`}>
              <a href={review.url} target="_blank" rel="noreferrer">{review.title}</a>
              <p className="muted">{review.repository} #{review.number}</p>
              {review.direct && <span className="muted">Requested from you</span>}
              {review.teams.length > 0 && <p className="muted">Team request · {review.teams.join(", ")}</p>}
            </li>
          ))}
        </ul>
      )}
      {issues.length > 0 && (
        <ul className="briefing-issues">
          {issues.map(({ repository, status, reason }) => (
            <li key={repository}>
              {repository} · {status === "incomplete" ? "Partial results" : "Unavailable"}{reason && ` · ${reasons[reason]}`}
            </li>
          ))}
        </ul>
      )}
    </BriefingSource>
  );
}
