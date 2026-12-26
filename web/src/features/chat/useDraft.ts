import { useRef, useState } from "react";
import type { Turn } from "../../../../shared/contracts/chat.ts";

type Draft = { text: string; pending?: Turn };
const key = "66:chat:current:draft";

function restoreDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw) {
      const saved = JSON.parse(raw) as Draft | null;
      if (typeof saved?.text === "string") return saved;
    }
  } catch {
    return { text: "" };
  }
  return { text: "" };
}

export function useDraft() {
  const [draft, setState] = useState(restoreDraft);
  const current = useRef(draft);

  function setDraft(update: Draft | ((previous: Draft) => Draft)) {
    const next = typeof update === "function" ? update(current.current) : update;
    current.current = next;
    setState(next);
    try {
      if (next.text) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch {
      // The draft remains usable when browser storage is unavailable.
    }
  }

  return { draft, setDraft };
}
