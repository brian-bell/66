import { useMutation, useQueryClient } from "@tanstack/react-query";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { SkillReport, SkillRun as Run } from "../../../../shared/contracts/skill.ts";
import { skillRunQuery, skillWorking, stopSkillRun } from "../../api/skill.ts";
import "./skills.css";

const unreadLabels: Record<string, string> = {
  unsupported: "Unsupported format", empty: "No readable text", blocked: "Not a public page",
  unreachable: "Could not reach the page", interrupted: "Reading did not finish",
};

export function SkillRun({ report, initial }: { report: SkillReport; initial: boolean }) {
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
        <a href={url} target="_blank" rel="noreferrer">{title}</a>{date && <time dateTime={date}>{date}</time>}
      </li>)}</ol>
    </div>}
    {report.unread.length > 0 && <div className="skill-sources">
      <h3>Pages 66 couldn’t read</h3>
      <ul>{report.unread.map(({ url, reason }) => <li key={url}>{url} <small className="muted">{unreadLabels[reason] ?? "Could not read"}</small></li>)}</ul>
    </div>}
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
