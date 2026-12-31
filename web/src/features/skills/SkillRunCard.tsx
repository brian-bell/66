import { EditorConflict } from "../../components/ui/EditorConflict.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Telescope } from "lucide-react";
import { useState } from "react";
import { researchPreviewLimits, type ResearchEvidence, type ResearchFinding, type ResearchPreview } from "../../../../shared/contracts/skill.ts";
import { chatMessages, conversationsQuery } from "../../api/chat.ts";
import { actOnSkillOffer, editSkillOffer, skillEvidenceQuery, skillOfferQuery, skillRunQuery, skillWorking } from "../../api/skill.ts";
import { SkillRun } from "./SkillRun.tsx";
import "./skills.css";

function EvidencePassage({ threadId, entryId, revision, finding, title }: {
  threadId: number;
  entryId: number;
  revision: number;
  finding: ResearchFinding;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const { data, isError, refetch } = useQuery({
    ...skillEvidenceQuery(threadId, entryId, revision, finding.id),
    enabled: open,
  });
  return <li>
    <p>{finding.text}</p>
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Read passage{title ? ` · ${title}` : ""}</summary>
      {open && (isError ? <p role="alert">Couldn’t load this passage. <button type="button" onClick={() => void refetch()}>Try again</button></p>
        : data ? <>
          <blockquote className="plain-text">{data.passage}</blockquote>
          <a href={data.source.url} target="_blank" rel="noreferrer">{data.source.title}</a>
        </> : <p role="status">Loading passage…</p>)}
    </details>
  </li>;
}

function ReportEvidence({ threadId, entryId, evidence }: { threadId: number; entryId: number; evidence: ResearchEvidence }) {
  return <div className="report-evidence">
    <details>
      <summary>Research scope</summary>
      <p className="plain-text">{evidence.scope}</p>
    </details>
    {evidence.findings.length > 0 && <>
      <h4>Findings and evidence</h4>
      <ul>{evidence.findings.map((finding) => <EvidencePassage
        key={finding.id} threadId={threadId} entryId={entryId} revision={evidence.reportRevision}
        finding={finding} title={evidence.sources.find(({ number }) => number === finding.source)?.title} />)}</ul>
    </>}
    {(evidence.shortParts.length > 0 || evidence.unreadCount > 0) && <>
      <h4>What 66 couldn’t cover</h4>
      {evidence.shortParts.length > 0 && <ul>{evidence.shortParts.map(({ part, sites, required }) => <li key={part}>
        {part} had {sites} of {required} required {required === 1 ? "site" : "sites"}.
      </li>)}</ul>}
      {evidence.unreadCount > 0 && <p>{evidence.unreadCount} unread {evidence.unreadCount === 1 ? "page" : "pages"}.</p>}
    </>}
  </div>;
}

function InlineReport({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  const { data, isError, refetch } = useQuery({
    queryKey: ["research-report", id],
    queryFn: async ({ signal }) => {
      let before: number | undefined;
      for (;;) {
        const page = await chatMessages(id, before, signal);
        const result = page.messages.find((message) => message.skillReport?.initial)?.skillReport;
        if (result || !page.earlier || !page.messages.length) return result ?? null;
        before = page.messages[0]!.id;
      }
    },
    enabled: open,
    staleTime: Infinity,
  });
  return <details className="inline-report" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Read here</summary>
    {open && (isError ? <p role="alert">Couldn’t load the report. <button type="button" onClick={() => void refetch()}>Try again</button></p>
      : data === null ? <p>Open the research chat to view the report.</p>
      : data ? <SkillRun {...data} /> : <p role="status">Loading report…</p>)}
  </details>;
}

export function SkillRunCard({ threadId, entryId }: { threadId: number; entryId: number }) {
  const client = useQueryClient();
  const query = skillOfferQuery(threadId, entryId);
  const { data, isError, refetch } = useQuery(query);
  const [edit, setEdit] = useState<{ revision: number; question: string; queries: string; urls: string }>();
  const action = useMutation({
    mutationFn: (choice: Parameters<typeof actOnSkillOffer>[2]) => actOnSkillOffer(threadId, entryId, choice),
    onSuccess: (card) => {
      client.setQueryData(query.queryKey, card);
      if (card.run) void client.invalidateQueries({ queryKey: skillRunQuery(card.run.conversationId).queryKey });
      void client.invalidateQueries({ queryKey: conversationsQuery.queryKey });
    },
    onError: () => { void refetch(); },
  });
  const save = useMutation({
    mutationFn: (preview: ResearchPreview) => editSkillOffer(threadId, entryId, preview),
    onSuccess: async (card) => {
      await client.cancelQueries({ queryKey: query.queryKey });
      client.setQueryData(query.queryKey, card);
      setEdit(undefined);
    },
    onError: () => { void refetch(); },
  });
  if (!data) return isError ? <p role="alert">Couldn’t load this skill offer. <button className="routine-secondary" type="button"
    onClick={() => void refetch()}>Try again</button></p> : <p role="status" className="muted">Loading skill offer…</p>;
  const { offer, run } = data;
  const preview = offer.preview;
  const editStale = Boolean(edit && edit.revision !== preview?.revision);
  return <section className="skill-card" aria-label={offer.name}>
    <h3><Telescope aria-hidden="true" />{offer.name}</h3>
    {run?.result ? <>
      {run.result.partial && <p className="muted">Partial report</p>}
      <p>{run.result.summary}</p>
      {run.result.evidence && <ReportEvidence threadId={threadId} entryId={entryId} evidence={run.result.evidence} />}
      <InlineReport id={run.conversationId} />
      <Link className="briefing-button" to="/chat/$threadId" params={{ threadId: String(run.conversationId) }}>
        Open report <ArrowUpRight aria-hidden="true" />
      </Link>
    </> : run ? <>
      <p role="status">{run.progress}</p>
      {skillWorking(run) && <button className="routine-secondary" type="button"
        disabled={action.isPending || run.status === "stopping"} onClick={() => action.mutate({ type: "stop" })}>Stop</button>}
    </> : offer.unavailable || !preview ? <>
      <p className="plain-text">{offer.question}</p>
      <p role="status">{offer.unavailable ?? "Ask for a fresh offer to review the public requests."}</p>
    </> : <>
      <p className="plain-text">{preview.question}</p>
      {(preview.queries.length > 0 || preview.urls.length > 0) && <>
        <p className="muted">Review the exact search terms and page URLs. Research can also open pages returned by these searches.</p>
        {preview.queries.length > 0 && <><h4>Public searches</h4><ul>{preview.queries.map((term) => <li key={term}>{term}</li>)}</ul></>}
        {preview.urls.length > 0 && <><h4>Public pages</h4><ul>{preview.urls.map((url) => <li key={url}>{url}</li>)}</ul></>}
      </>}
      {edit ? <form className="research-preview-editor" onSubmit={(event) => {
        event.preventDefault();
        if (editStale || save.isPending) return;
        const lines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);
        save.mutate({ ...edit, queries: lines(edit.queries), urls: lines(edit.urls) });
      }}>
        <label>Public brief<textarea required maxLength={researchPreviewLimits.question} value={edit.question}
          onChange={(event) => setEdit({ ...edit, question: event.target.value })} /></label>
        <label>Public searches, one per line<textarea value={edit.queries}
          onChange={(event) => setEdit({ ...edit, queries: event.target.value })} /></label>
        <label>Public page URLs, one per line<textarea value={edit.urls}
          onChange={(event) => setEdit({ ...edit, urls: event.target.value })} /></label>
        {editStale && <EditorConflict message="This research brief changed. Choose which copy to edit."
          disabled={save.isPending} resolve={(keepMine) => {
            setEdit(keepMine ? { ...edit, revision: preview.revision }
              : { ...preview, queries: preview.queries.join("\n"), urls: preview.urls.join("\n") });
            save.reset();
          }} />}
        <div className="research-preview-actions">
          <button className="briefing-button" type="submit" disabled={editStale || save.isPending}>{save.isPending ? "Saving…" : "Save preview"}</button>
          <button className="routine-secondary" type="button" disabled={save.isPending} onClick={() => { save.reset(); setEdit(undefined); }}>Cancel</button>
        </div>
      </form> : <div className="research-preview-actions">
        <button className="briefing-button" type="button" disabled={action.isPending} onClick={() => action.mutate({ type: "start", revision: preview.revision })}>
          {action.isPending ? "Starting…" : "Start"}
        </button>
        <button className="routine-secondary" type="button" disabled={action.isPending} onClick={() => {
          action.reset();
          setEdit({ ...preview, queries: preview.queries.join("\n"), urls: preview.urls.join("\n") });
        }}>Edit preview</button>
      </div>}
    </>}
    {save.isError && !editStale ? <p role="alert">{save.error.message}</p>
      : action.isError ? <p role="alert">{action.error.message}</p> : isError && <p role="status" className="muted">Reconnecting to research…</p>}
  </section>;
}
