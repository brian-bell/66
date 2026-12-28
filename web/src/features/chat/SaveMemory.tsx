import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { ChatRequestError, memoriesQuery, projectsQuery, updateMemory } from "../../api/chat.ts";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { memoryConflict, MemoryFields, memoryTextLength } from "./MemoryDetails.tsx";

export function SaveMemory({ text, close, source, projectId }: {
  text: string;
  close: () => void;
  source?: { conversationId: number; entryId: number };
  projectId?: string;
}) {
  const client = useQueryClient();
  const editor = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(text);
  const [topic, setTopic] = useState("");
  const [kind, setKind] = useState<"preference" | "decision">("preference");
  const memories = useQuery({ ...memoriesQuery, enabled: Boolean(source) });
  const conflict = memoryConflict(memories.data?.memories, kind, topic, projectId);
  const save = useMutation({
    mutationFn: updateMemory,
    networkMode: "always",
    onSuccess: async (next) => {
      await client.cancelQueries({ queryKey: memoriesQuery.queryKey });
      client.setQueryData(memoriesQuery.queryKey, next);
      if (projectId) void client.invalidateQueries({ queryKey: projectsQuery.queryKey });
    },
    onError: () => { if (source) void memories.refetch(); },
  });
  useLayoutEffect(() => {
    editor.current?.closest("dialog")?.showModal();
    editor.current?.focus();
  }, []);
  const length = draft.trim().length;
  return <Dialog id="save-memory" title="Save to memories" onClose={close}>
    {save.isSuccess ? <>
      <p role="status">{save.variables && "id" in save.variables ? "Memory corrected." : "Memory saved."} Manage it in Settings.</p>
      <form method="dialog"><button className="briefing-button">Done</button></form>
    </> : <div className="profile-settings">
      <p className="muted" id="memory-context">Remove secrets and personal details you don’t want 66 to use in other chats.{projectId && " This memory will be scoped to this project."}</p>
      <textarea ref={editor} aria-label="Memory" aria-describedby="memory-context memory-size" rows={5}
        value={draft} readOnly={save.isPending} onChange={(event) => { setDraft(event.target.value); save.reset(); }} />
      <p id="memory-size" className="muted">{length > memoryTextLength ? "Shorten to 1,000 characters to save." : `${length} / 1,000 characters`}</p>
      {source && <MemoryFields kind={kind} topic={topic} disabled={save.isPending} onKind={setKind} onTopic={setTopic} />}
      {conflict && <p className="memory-conflict">Saved for this topic <strong>{conflict.text}</strong></p>}
      <div className="profile-controls">
        <form method="dialog"><button className="composer-action" disabled={save.isPending}>Cancel</button></form>
        <button type="button" className="briefing-button" disabled={!length || length > memoryTextLength || save.isPending}
          onClick={() => save.mutate(conflict ? { text: draft.trim(), id: conflict.id, baseRevision: conflict.revision ?? 0, source }
            : { text: draft.trim(), ...(source && { source, projectId }), ...(topic.trim() && { kind, topic: topic.trim() }) })}>
          {save.isPending ? "Saving…" : conflict ? "Replace saved memory" : "Save memory"}
        </button>
      </div>
      {save.isError && <p role="alert">{save.error instanceof ChatRequestError && save.error.status < 500
        ? save.error.message : "Couldn’t save this memory. Try again."}</p>}
    </div>}
  </Dialog>;
}
