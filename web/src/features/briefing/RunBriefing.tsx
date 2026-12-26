import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CalendarDays } from "lucide-react";
import { useRef } from "react";
import { briefingRuns, startBriefing } from "../../api/briefing.ts";
import { morningRoutine } from "../../api/routine.ts";
import { conversationsQuery } from "../../api/chat.ts";

const pendingKey = "66:briefing:pending";

export function RunBriefing({ onStart, className = "briefing-button", label = "Run briefing" }: {
  onStart?: () => void; className?: string; label?: string;
}) {
  const requestId = useRef<string>(undefined);
  const navigate = useNavigate();
  const client = useQueryClient();
  const start = useMutation({
    mutationFn: startBriefing,
    networkMode: "always",
    onSuccess: (run) => {
      const query = briefingRuns(run.conversationId);
      client.setQueryData(query.queryKey, (saved) => {
        if (saved?.some((item) => item.requestId === run.requestId)) return saved;
        return [run, ...(saved ?? [])];
      });
      void client.invalidateQueries({ queryKey: query.queryKey });
      void client.invalidateQueries({ queryKey: conversationsQuery.queryKey });
      void client.invalidateQueries({ queryKey: morningRoutine.queryKey });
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
