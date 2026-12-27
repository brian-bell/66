import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Telescope } from "lucide-react";
import { conversationsQuery } from "../../api/chat.ts";
import { actOnSkillOffer, skillOfferQuery, skillRunQuery, skillWorking } from "../../api/skill.ts";
import "./skills.css";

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
      <Link className="briefing-button" to="/chat/$threadId" params={{ threadId: String(run.conversationId) }}>
        Open report <ArrowUpRight aria-hidden="true" />
      </Link>
    </> : run ? <>
      <p role="status">{run.progress}</p>
      {skillWorking(run) && <button className="routine-secondary" type="button"
        disabled={action.isPending || run.status === "stopping"} onClick={() => action.mutate("stop")}>Stop</button>}
    </> : offer.unavailable ? <p role="status">{offer.unavailable}</p> : <>
      <p>Research this request using public sources.</p>
      <button className="briefing-button" type="button" disabled={action.isPending} onClick={() => action.mutate("start")}>
        {action.isPending ? "Starting…" : "Start"}
      </button>
    </>}
    {action.isError ? <p role="alert">{action.error.message}</p> : isError && <p role="status" className="muted">Reconnecting to research…</p>}
  </section>;
}
