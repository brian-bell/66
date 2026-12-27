import { useId } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { SkillReport, SkillRun as Run } from "../../../../shared/contracts/skill.ts";
import { skillRunQuery, skillWorking, stopSkillRun } from "../../api/skill.ts";
import "./skills.css";

const unreadLabels: Record<string, string> = {
  unsupported: "Unsupported format", empty: "No readable text", blocked: "Not a public page",
  unreachable: "Could not reach the page", interrupted: "Reading did not finish",
  refused: "Site blocks automated reading", "sign-in-required": "Site requires sign-in", "rate-limited": "Site limited automated requests", "no-findings": "Could not extract usable findings",
  "out-of-scope": "Outside the report’s scope", "unclear-scope": "Could not confirm the page was in scope",
};

const sourceDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

export function SkillRun({ report, initial }: { report: SkillReport; initial: boolean }) {
  const coverageId = useId();
  const unreadSites = Map.groupBy(report.unread, ({ url, site }) => site ?? new URL(url).hostname.replace(/^www\./, ""));
  const read = new Set(report.sources.map(({ url }) => url));
  return <section className="skill-report" aria-label={initial ? "Research report" : "Research follow-up"}>
    {initial && <h2>Research report</h2>}
    {report.partial && <p className="muted">Partial report</p>}
    <div className="markdown">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img"]}
        urlTransform={(url) => read.has(url) ? url : ""}
        components={{ a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <>{children}</> }}>
        {report.markdown}
      </Markdown>
    </div>
    {report.sources.length > 0 && <div className="skill-sources">
      <h3>Sources</h3>
      <ol>{report.sources.map(({ number, url, title, date }) => <li key={url} value={number}>
        <a href={url} target="_blank" rel="noreferrer">{title}</a>
        <small>{new URL(url).hostname.replace(/^www\./, "")}{date && <> <time dateTime={date}>{sourceDate.format(new Date(date))}</time></>}</small>
      </li>)}</ol>
    </div>}
    {(!!report.shortParts?.length || unreadSites.size > 0) && <section className="skill-sources skill-coverage" aria-labelledby={coverageId}>
      <h3 id={coverageId}>What 66 couldn’t cover</h3>
      {!!report.shortParts?.length && <ul>{report.shortParts.map(({ part, sites, required }) => <li key={part}>
        {part}: {sites === 0 ? "No usable sites" : `${sites} usable site`}; needed {required}.
      </li>)}</ul>}
      {unreadSites.size > 0 && <details>
        <summary>{report.unread.length} unread {report.unread.length === 1 ? "page" : "pages"} across {unreadSites.size} {unreadSites.size === 1 ? "site" : "sites"}</summary>
        <ul className="skill-unread-sites">{Array.from(unreadSites, ([site, pages]) => {
          const reason = pages[0]?.reason;
          const shared = reason && pages.every((page) => page.reason === reason) ? reason : undefined;
          return <li key={site}>
            <strong>{site}</strong>{shared && <small>{unreadLabels[shared] ?? "Could not read"}</small>}
            <ul>{pages.map(({ url, reason }) => <li key={url}>{url}
              {!shared && <small>{unreadLabels[reason] ?? "Could not read"}</small>}
            </li>)}</ul>
          </li>;
        })}</ul>
      </details>}
    </section>}
  </section>;
}

export function SkillRunProgress({ run }: { run: Run }) {
  const client = useQueryClient();
  const stop = useMutation({ mutationFn: () => stopSkillRun(run.conversationId), onSuccess: (updated) => {
    client.setQueryData(skillRunQuery(run.conversationId).queryKey, updated);
  } });
  if (run.status === "completed") return null;
  return <div className="skill-run-progress">
    <p role="status">{run.progress}</p>
    {skillWorking(run) && <button className="routine-secondary" type="button" onClick={() => stop.mutate()}
      disabled={stop.isPending || run.status === "stopping"}>Stop</button>}
    {stop.isError && <p role="alert">{stop.error.message}</p>}
  </div>;
}
