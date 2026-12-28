import type { UploadedChatFile } from "../../../../shared/contracts/chat-files.ts";
import { useRef, useState } from "react";
import type { ConversationSummary, Turn } from "../../../../shared/contracts/chat.ts";

type Draft = Pick<Turn, "text" | "image" | "effort"> & { pending?: Turn; files?: UploadedChatFile[] };
const legacyKey = "66:chat:current:draft";

function restoreDraft(key: string, isRoot: boolean): Draft {
  try {
    const raw = sessionStorage.getItem(key) ?? (isRoot ? sessionStorage.getItem(legacyKey) : null);
    if (raw) {
      const saved = JSON.parse(raw) as Draft | null;
      if (typeof saved?.text === "string") {
        const image = sessionStorage.getItem(key + ":image");
        if (image) saved.image = JSON.parse(image);
        if (saved.pending) saved.pending.image = saved.image;
        return saved;
      }
    }
  } catch {
    return { text: "" };
  }
  return { text: "" };
}

export function useDraft(thread?: ConversationSummary, temporary = false, projectId?: string) {
  const key = `66:chat:${thread?.id ?? (projectId ? `new:${projectId}` : "new")}:draft`;
  const [draft, setState] = useState(() => temporary ? { text: "" } as Draft : restoreDraft(key, thread?.isRoot ?? false));
  const current = useRef(draft);
  const storedImage = useRef(draft.image);

  function setDraft(update: Draft | ((previous: Draft) => Draft)) {
    const next = typeof update === "function" ? update(current.current) : update;
    current.current = next;
    setState(next);
    if (temporary) return;
    try {
      if (next.image !== storedImage.current) {
        if (next.image) sessionStorage.setItem(key + ":image", JSON.stringify(next.image));
        else sessionStorage.removeItem(key + ":image");
        storedImage.current = next.image;
      }
      if (next.text || next.image || next.files?.length) sessionStorage.setItem(key, JSON.stringify({ ...next, image: undefined,
        pending: next.pending && { ...next.pending, image: undefined },
      }));
      else sessionStorage.removeItem(key);
      if (thread?.isRoot) sessionStorage.removeItem(legacyKey);
    } catch {
      storedImage.current = undefined;
      try {
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(key + ":image");
      } catch { return; }
    }
  }

  return { draft, setDraft };
}
