import { useEffect, useState } from "react";
import type { Progress } from "../../../../shared/contracts/chat.ts";

const effortLabels = { low: "Quick", medium: "Standard", high: "Deep" };

function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return seconds >= 5 && <span aria-hidden="true">{seconds}s</span>;
}

export function ReplyActivity({ progress, sending, stopping }: {
  progress: Progress;
  sending: boolean;
  stopping: boolean;
}) {
  const running = progress.status === "running";
  const effort = running && progress.effort;
  const label = stopping ? "Stopping reply…"
    : !running ? sending ? "Sending message…" : "Message received"
    : progress.activity || (progress.partial ? "Writing reply" : "Thinking");

  return (
    <div className="reply-activity">
      <span className="reply-pulse" aria-hidden="true"><i /><i /><i /></span>
      <p role="status" aria-atomic="true">
        <span>{label}</span>
        {effort && !stopping && <span className="reply-effort">{effortLabels[effort]}</span>}
      </p>
      <Elapsed />
    </div>
  );
}
