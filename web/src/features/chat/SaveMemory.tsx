import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { ChatRequestError, memoriesQuery, updateMemory } from "../../api/chat.ts";
import { Dialog } from "../../components/ui/Dialog.tsx";

export function SaveMemory({ text, close }: { text: string; close: () => void }) {
  const client = useQueryClient();
  const editor = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(text);
  const save = useMutation({
    mutationFn: updateMemory,
    networkMode: "always",
    onSuccess: async (next) => {
      await client.cancelQueries({ queryKey: memoriesQuery.queryKey });
      client.setQueryData(memoriesQuery.queryKey, next);
    },
  });
  useLayoutEffect(() => {
    editor.current?.closest("dialog")?.showModal();
    editor.current?.focus();
  }, []);
  const length = draft.trim().length;
  return <Dialog id="save-memory" title="Save to memories" onClose={close}>
    {save.isSuccess ? <>
      <p role="status">Memory saved. Manage it in Settings.</p>
      <form method="dialog"><button className="briefing-button">Done</button></form>
    </> : <div className="profile-settings">
      <p className="muted" id="memory-context">Remove secrets and personal details you don’t want 66 to use in other chats.</p>
      <textarea ref={editor} aria-label="Memory" aria-describedby="memory-context memory-size" rows={5}
        value={draft} readOnly={save.isPending} onChange={(event) => { setDraft(event.target.value); save.reset(); }} />
      <p id="memory-size" className="muted">{length > 1000 ? "Shorten to 1,000 characters to save." : `${length} / 1,000 characters`}</p>
      <div className="profile-controls">
        <form method="dialog"><button className="composer-action" disabled={save.isPending}>Cancel</button></form>
        <button type="button" className="briefing-button" disabled={!length || length > 1000 || save.isPending}
          onClick={() => save.mutate({ text: draft.trim() })}>{save.isPending ? "Saving…" : "Save memory"}</button>
      </div>
      {save.isError && <p role="alert">{save.error instanceof ChatRequestError && save.error.status === 409
        ? save.error.message : "Couldn’t save this memory. Try again."}</p>}
    </div>}
  </Dialog>;
}
