import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Progress, Transcript } from "../../../../shared/contracts/chat.ts";
import { eventUrl, transcriptKey } from "../../api/chat.ts";

export function useChatStream() {
  const client = useQueryClient();
  const { data: transcript } = useQuery<Transcript>({ queryKey: transcriptKey, queryFn: skipToken });
  const [connection, setConnection] = useState<"connecting" | "connected" | "reconnecting">("connecting");
  const [progress, setProgress] = useState<Progress>({ status: "idle", partial: "" });

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout>;
    let delay = 1000;

    function connect() {
      const stream = new EventSource(eventUrl);
      source = stream;
      let snapshot: Transcript | undefined;

      stream.addEventListener("transcript", (event: MessageEvent<string>) => {
        snapshot = JSON.parse(event.data) as Transcript;
      });
      stream.addEventListener("progress", (event: MessageEvent<string>) => {
        const next = JSON.parse(event.data) as Progress;
        if (snapshot) {
          client.setQueryData(transcriptKey, snapshot);
          snapshot = undefined;
        }
        setProgress(next);
        setConnection("connected");
        delay = 1000;
      });
      stream.onerror = () => {
        stream.close();
        setConnection("reconnecting");
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 10_000);
      };
    }

    connect();
    return () => {
      source.close();
      clearTimeout(retry);
    };
  }, [client]);

  return { transcript, connection, progress };
}
