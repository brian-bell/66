import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Telescope } from "lucide-react";
import { useState } from "react";
import { chatMessages, conversationsQuery } from "../../api/chat.ts";
import { actOnSkillOffer, skillOfferQuery, skillRunQuery, skillWorking } from "../../api/skill.ts";
import { SkillRun } from "./SkillRun.tsx";
import "./skills.css";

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
  const action = useMutation({
    mutationFn: (choice: "start" | "stop") => actOnSkillOffer(threadId, entryId, choice),
    onSuccess: (card) => {
      client.setQueryData(query.queryKey, card);
      if (card.run) void client.invalidateQueries({ queryKey: skillRunQuery(card.run.conversationId).queryKey });
      void client.invalidateQueries({ queryKey: conversationsQuery.queryKey });
    },
    onError: () => { void refetch(); },
  });
  if (!data) return isError ? <p role="alert">Couldn’t load this skill offer. <button className="routine-secondary" type="button"
    onClick={() => void refetch()}>Try again</button></p> : <p role="status" className="muted">Loading skill offer…</p>;
  const { offer, run } = data;
  return <section className="skill-card" aria-label={offer.name}>
    <h3><Telescope aria-hidden="true" />{offer.name}</h3>
    {run?.result ? <>
      {run.result.partial && <p className="muted">Partial report</p>}
      <p>{run.result.summary}</p>
      <InlineReport id={run.conversationId} />
      <Link className="briefing-button" to="/chat/$threadId" params={{ threadId: String(run.conversationId) }}>
        Open report <ArrowUpRight aria-hidden="true" />
      </Link>
    </> : run ? <>
      <p role="status">{run.progress}</p>
      {skillWorking(run) && <button className="routine-secondary" type="button"
        disabled={action.isPending || run.status === "stopping"} onClick={() => action.mutate("stop")}>Stop</button>}
    </> : offer.unavailable ? <p role="status">{offer.unavailable}</p> : <>
      <p className="plain-text">{offer.question}</p>
      <p className="muted">Check the request for private details before starting. Web skills can send search terms to public services.</p>
      <button className="briefing-button" type="button" disabled={action.isPending} onClick={() => action.mutate("start")}>
        {action.isPending ? "Starting…" : "Start"}
      </button>
    </>}
    {action.isError ? <p role="alert">{action.error.message}</p> : isError && <p role="status" className="muted">Reconnecting to research…</p>}
  </section>;
}
