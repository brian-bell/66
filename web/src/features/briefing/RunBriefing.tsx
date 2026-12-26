import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CalendarDays } from "lucide-react";
import { useRef } from "react";
import { briefingRuns, startBriefing } from "../../api/briefing.ts";
import { morningBriefingId } from "../../../../shared/contracts/routine.ts";
import { routineQuery, routinesQuery } from "../../api/routine.ts";
import { conversationsQuery } from "../../api/chat.ts";

export function RunBriefing({ onStart, className = "briefing-button", label = "Run briefing", routineId = morningBriefingId }: {
  onStart?: () => void; className?: string; label?: string; routineId?: string;
}) {
  const pendingKey = routineId === morningBriefingId ? "66:briefing:pending" : `66:briefing:pending:${routineId}`;
  const requestId = useRef<string>(undefined);
  const navigate = useNavigate();
  const client = useQueryClient();
  const start = useMutation({
    mutationFn: (id: string) => startBriefing(id, routineId),
    networkMode: "always",
    onSuccess: (run) => {
      const query = briefingRuns(run.conversationId);
      client.setQueryData(query.queryKey, (saved) => {
        if (saved?.some((item) => item.requestId === run.requestId)) return saved;
        return [run, ...(saved ?? [])];
      });
      void client.invalidateQueries({ queryKey: query.queryKey });
      void client.invalidateQueries({ queryKey: conversationsQuery.queryKey });
      void client.invalidateQueries({ queryKey: routineQuery(routineId).queryKey });
      void client.invalidateQueries({ queryKey: routinesQuery.queryKey });
    },
  });

  function runBriefing() {
    let id = requestId.current ?? crypto.randomUUID();
    try {
      id = sessionStorage.getItem(pendingKey) ?? id;
      sessionStorage.setItem(pendingKey, id);
    } catch {
      // The current view can still retry with the same ID.
    }
    requestId.current = id;
    start.mutate(id, {
      onSuccess: ({ conversationId }) => {
        requestId.current = undefined;
        try {
          if (sessionStorage.getItem(pendingKey) === id) sessionStorage.removeItem(pendingKey);
        } catch {
          // The request ID is still cleared in this view.
        }
        onStart?.();
        void navigate({ to: "/chat/$threadId", params: { threadId: String(conversationId) } });
      },
    });
  }

  return (
    <>
      <button className={className} type="button" onClick={runBriefing} disabled={start.isPending}>
        <CalendarDays /> {start.isPending ? "Starting briefing…" : label}
      </button>
      {start.isError && <p role="alert">Couldn’t start the briefing. Try again.</p>}
    </>
  );
}
