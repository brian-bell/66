import { EditorConflict } from "../../components/ui/EditorConflict.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { capabilitiesQuery, ChatRequestError, memoriesQuery, projectsQuery, updateMemory } from "../../api/chat.ts";
import { memoryConflict, MemoryDetails, MemoryFields, memoryTextLength } from "../chat/MemoryDetails.tsx";

export function Memories() {
  const client = useQueryClient();
  const { data, isError, refetch } = useQuery(memoriesQuery);
  const { data: capabilities } = useQuery(capabilitiesQuery);
  const projects = useQuery({ ...projectsQuery, enabled: Boolean(capabilities?.privateContext) });
  const [draft, setDraft] = useState("");
  const [kind, setKind] = useState<"preference" | "decision">("preference");
  const [topic, setTopic] = useState("");
  const [confirm, setConfirm] = useState<string>();
  const [edit, setEdit] = useState<{ id: string; text: string; revision: number }>();
  const conflict = memoryConflict(data?.memories, kind, topic);
  const editedMemory = edit && data?.memories.find(({ id }) => id === edit.id);
  const staleCorrection = editedMemory && (editedMemory.revision ?? 0) !== edit?.revision;
  const update = useMutation({
    mutationFn: updateMemory,
    networkMode: "always",
    onSuccess: async (next, change) => {
      await client.cancelQueries({ queryKey: memoriesQuery.queryKey });
      client.setQueryData(memoriesQuery.queryKey, next);
      if ("text" in change && (!("id" in change) || change.id !== edit?.id)) {
        setDraft("");
        setTopic("");
      }
      if ("id" in change) {
        setEdit(undefined);
        void client.invalidateQueries({ queryKey: projectsQuery.queryKey });
      }
      setConfirm(undefined);
    },
    onError: () => { void refetch(); },
  });
  return (
    <section className="memories" aria-labelledby="memory-title">
      <h3 id="memory-title">Saved memories</h3>
      <p id="memory-help" className="muted">Save preferences and decisions for future chats. Keep secrets out of memories. Forgetting a memory removes it from future retrieval. Source transcripts and backups remain.</p>
      {isError && <p role="alert">Couldn’t load memories. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
      {!isError && !data && <p role="status">Loading memories…</p>}
      {data && <>
        {data.memories.length > 0 && <ul>{data.memories.map((memory) => {
          const { id, text, projectId, revision = 0 } = memory;
          const editing = edit?.id === id ? edit : undefined;
          const stale = editing && staleCorrection;
          const scope = projectId ? projects.data?.projects.find((project) => project.id === projectId)?.name ?? "Project" : "Personal";
          return <li key={id}>
            <div className="memory-row">
              <div className="memory-description">
                {memory.topic && <strong>{memory.topic}</strong>}
                <p className="plain-text">{text}</p>
                {capabilities?.privateContext && <MemoryDetails memory={memory} scope={scope} />}
              </div>
              <div className="memory-actions">
                {confirm === id ? <>
                  <button className="composer-action" type="button" disabled={update.isPending} onClick={() => setConfirm(undefined)}>Cancel</button>
                  <button className="composer-action" type="button" disabled={update.isPending} onClick={() => update.mutate({ id })}>Confirm forget</button>
                </> : <>
                  {capabilities?.privateContext && !editing && <button className="composer-action" type="button" disabled={update.isPending}
                    onClick={() => { setEdit({ id, text, revision }); setConfirm(undefined); update.reset(); }}>Correct</button>}
                  {!editing && <button className="composer-action muted" type="button" disabled={update.isPending}
                    onClick={() => { setConfirm(id); setEdit(undefined); update.reset(); }}>Forget</button>}
                </>}
              </div>
            </div>
            {editing && <form onSubmit={(event) => {
              event.preventDefault();
              if (editing.text.trim() && !stale && !update.isPending) update.mutate({ id, text: editing.text.trim(), baseRevision: editing.revision });
            }}>
              <textarea aria-label="Corrected memory" rows={3} maxLength={memoryTextLength} value={editing.text} readOnly={update.isPending}
                onChange={(event) => setEdit({ ...editing, text: event.target.value })} />
              {stale && <EditorConflict message="The saved memory changed. Review the current version above."
                disabled={update.isPending} resolve={(keepMine) => {
                  setEdit({ id, text: keepMine ? editing.text : text, revision });
                  update.reset();
                }} />}
              <div className="memory-actions">
                <button className="composer-action" type="button" disabled={update.isPending} onClick={() => { setEdit(undefined); update.reset(); }}>Cancel</button>
                {!stale && <button className="briefing-button" type="submit" disabled={!editing.text.trim() || update.isPending}>Save correction</button>}
              </div>
            </form>}
          </li>;
        })}</ul>}
        <form onSubmit={(event) => {
          event.preventDefault();
          if (!draft.trim() || update.isPending) return;
          update.mutate(conflict ? { id: conflict.id, text: draft.trim(), baseRevision: conflict.revision ?? 0 }
            : { text: draft.trim(), ...(capabilities?.privateContext && topic.trim() && { kind, topic: topic.trim() }) });
        }}>
          <textarea aria-label="New memory" aria-describedby="memory-help" value={draft} rows={2} maxLength={memoryTextLength}
            placeholder="I prefer morning meetings." readOnly={update.isPending}
            onChange={(event) => { setDraft(event.target.value); update.reset(); }} />
          {capabilities?.privateContext && <MemoryFields kind={kind} topic={topic} onKind={setKind} onTopic={setTopic} disabled={update.isPending} />}
          {conflict && <p className="memory-conflict">Saved for this topic <strong>{conflict.text}</strong></p>}
          <div className="profile-controls">
            <button className="briefing-button" type="submit" disabled={update.isPending || !draft.trim() || Boolean(edit)}>
              {conflict ? "Replace saved memory" : "Save memory"}
            </button>
          </div>
        </form>
        {update.isSuccess && <p role="status">{"id" in update.variables
          ? "text" in update.variables ? "Memory corrected." : "Memory forgotten." : "Memory saved."}</p>}
        {update.isError && !staleCorrection && <p role="alert">{update.error instanceof ChatRequestError && update.error.status < 500
          ? update.error.message : "Couldn’t update memories. Check the list and try again."}</p>}
      </>}
    </section>
  );
}
