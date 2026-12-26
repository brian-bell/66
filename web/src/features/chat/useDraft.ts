import { useRef, useState } from "react";
import type { ConversationSummary, Turn } from "../../../../shared/contracts/chat.ts";

type Draft = { text: string; pending?: Turn };
const legacyKey = "66:chat:current:draft";

function restoreDraft(key: string, isRoot: boolean): Draft {
  try {
    const raw = sessionStorage.getItem(key) ?? (isRoot ? sessionStorage.getItem(legacyKey) : null);
    if (raw) {
      const saved = JSON.parse(raw) as Draft | null;
      if (typeof saved?.text === "string") return saved;
    }
  } catch {
    return { text: "" };
  }
  return { text: "" };
}

export function useDraft(thread?: ConversationSummary) {
  const key = `66:chat:${thread?.id ?? "new"}:draft`;
  const [draft, setState] = useState(() => restoreDraft(key, thread?.isRoot ?? false));
  const current = useRef(draft);

  function setDraft(update: Draft | ((previous: Draft) => Draft)) {
    const next = typeof update === "function" ? update(current.current) : update;
    current.current = next;
    setState(next);
    try {
      if (next.text) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
      if (thread?.isRoot) sessionStorage.removeItem(legacyKey);
    } catch {
      return;
    }
  }

  return { draft, setDraft };
}
