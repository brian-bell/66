import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { createParser } from "eventsource-parser";
import { useEffect, useState } from "react";
import type { Progress, Transcript } from "../../../../shared/contracts/chat.ts";
import { mergeSnapshot } from "./useHistory.ts";
import { apiFetch } from "../../api/auth.ts";
import { eventUrl, transcriptKey } from "../../api/chat.ts";

export function useChatStream(threadId?: number) {
  const client = useQueryClient();
  const { data: transcript } = useQuery<Transcript>({ queryKey: transcriptKey(threadId), queryFn: skipToken });
  const [connection, setConnection] = useState<"connecting" | "connected" | "reconnecting">("connecting");
  const [progress, setProgress] = useState<Progress>({ status: "idle", partial: "" });

  useEffect(() => {
    if (threadId === undefined) return;
    const url = eventUrl(threadId);
    const key = transcriptKey(threadId);
    const controller = new AbortController();
    const { signal } = controller;
    let retry: ReturnType<typeof setTimeout>;
    let delay = 1000;

    async function connect() {
      let snapshot: Transcript | undefined;
      let last: Progress | undefined;
      const parser = createParser({
        onEvent({ event, data }) {
          if (signal.aborted) return;
          if (event === "transcript") snapshot = JSON.parse(data) as Transcript;
          if (event === "delta") {
            const delta = JSON.parse(data) as { offset: number; text: string };
            if (!last || last.partial.length !== delta.offset) throw new Error("Missing stream update");
            last = { ...last, partial: last.partial + delta.text };
            setProgress(last);
          }
          if (event === "progress") {
            const next = JSON.parse(data) as Progress;
            if (snapshot) {
              const nextTranscript = snapshot;
              client.setQueryData<Transcript>(key, (current) => mergeSnapshot(current, nextTranscript));
              snapshot = undefined;
            }
            last = next;
            setProgress(next);
            setConnection("connected");
            delay = 1000;
          }
        },
      });

      try {
        const response = await apiFetch(url, { headers: { Accept: "text/event-stream", "X-66-Deltas": "1" }, signal });
        if (response.status === 401) return;
        if (response.ok && response.body && response.headers.get("content-type")?.startsWith("text/event-stream")) {
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done || signal.aborted) break;
              parser.feed(value);
            }
          } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
          }
        }
      } catch {
        if (signal.aborted) return;
      }
      if (signal.aborted) return;
      setConnection("reconnecting");
      retry = setTimeout(() => void connect(), delay);
      delay = Math.min(delay * 2, 10_000);
    }

    void connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [client, threadId]);

  return { transcript, connection, progress };
}
