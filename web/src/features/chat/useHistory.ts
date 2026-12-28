import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Transcript } from "../../../../shared/contracts/chat.ts";
import { chatMessages, transcriptKey } from "../../api/chat.ts";

export function mergeSnapshot(current: Transcript | undefined, next: Transcript) {
  const first = next.messages[0];
  if (!current || !next.earlier || !first || !current.messages.some(({ id }) => id === first.id)) return next;
  return { messages: [...current.messages.filter(({ id }) => id < first.id), ...next.messages], earlier: current.earlier };
}

export function useHistory(threadId: number | undefined, transcript: Transcript | undefined,
  scroll: RefObject<HTMLElement | null>, pinned: RefObject<boolean>) {
  const client = useQueryClient();
  const anchor = useRef<{ element: Element; top: number } | undefined>(undefined);
  const earlier = useMutation({
    mutationFn: ({ id, before }: { id: number; before: number }) => chatMessages(id, before, AbortSignal.timeout(15_000)),
    onSuccess: (page, { id, before }) => {
      const element = scroll.current?.querySelector(".messages > li");
      if (element) anchor.current = { element, top: element.getBoundingClientRect().top };
      pinned.current = false;
      client.setQueryData<Transcript>(transcriptKey(id), (current) => !current || current.messages[0]?.id !== before
        ? current : { messages: [...page.messages, ...current.messages], earlier: page.earlier });
    },
  });
  useLayoutEffect(() => {
    if (!anchor.current || !scroll.current) return;
    scroll.current.scrollTop += anchor.current.element.getBoundingClientRect().top - anchor.current.top;
    anchor.current = undefined;
  }, [scroll, transcript]);
  const before = transcript?.messages[0]?.id;
  const load = threadId && before && transcript?.earlier ? () => earlier.mutate({ id: threadId, before }) : undefined;
  return { load, loading: earlier.isPending, error: earlier.isError };
}
