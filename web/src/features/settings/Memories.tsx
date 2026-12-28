import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ChatRequestError, memoriesQuery, updateMemory } from "../../api/chat.ts";

export function Memories() {
  const client = useQueryClient();
  const { data, isError, refetch } = useQuery(memoriesQuery);
  const [draft, setDraft] = useState("");
  const [confirm, setConfirm] = useState<string>();
  const update = useMutation({
    mutationFn: updateMemory,
    networkMode: "always",
    onSuccess: async (next, change) => {
      await client.cancelQueries({ queryKey: memoriesQuery.queryKey });
      client.setQueryData(memoriesQuery.queryKey, next);
      if ("text" in change) setDraft("");
      setConfirm(undefined);
    },
    onError: () => { void refetch(); },
  });
  return (
    <section className="memories" aria-labelledby="memory-title">
      <h3 id="memory-title">Saved memories</h3>
      <p id="memory-help" className="muted">Save preferences and decisions for future chats. Keep secrets out of memories. When 66 recognizes a draft request, it skips saved memories. Past messages can still contain private details, even after you forget a memory.</p>
      {isError && <p role="alert">Couldn’t load memories. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
      {!isError && !data && <p role="status">Loading memories…</p>}
      {data && <>
        {data.memories.length > 0 && <ul>{data.memories.map(({ id, text }) => (
          <li key={id}>
            <p className="plain-text">{text}</p>
            {confirm === id ? <div>
              <button className="composer-action" type="button" disabled={update.isPending} onClick={() => setConfirm(undefined)}>Cancel</button>
              <button className="composer-action" type="button" disabled={update.isPending} onClick={() => update.mutate({ id })}>Confirm forget</button>
            </div> : <button className="composer-action muted" type="button" disabled={update.isPending} onClick={() => setConfirm(id)}>Forget</button>}
          </li>
        ))}</ul>}
        <form onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim() && !update.isPending) update.mutate({ text: draft.trim() });
        }}>
          <textarea aria-label="New memory" aria-describedby="memory-help" value={draft} rows={2} maxLength={1000}
            placeholder="I prefer morning meetings." readOnly={update.isPending}
            onChange={(event) => { setDraft(event.target.value); update.reset(); }} />
          <div className="profile-controls">
            <button className="briefing-button" type="submit" disabled={update.isPending || !draft.trim()}>Save memory</button>
            {update.isSuccess && <p role="status">{"text" in update.variables ? "Memory saved." : "Memory forgotten."}</p>}
            {update.isError && <p role="alert">{update.error instanceof ChatRequestError && update.error.status === 409
              ? update.error.message : "Couldn’t update memories. Check the list and try again."}</p>}
          </div>
        </form>
      </>}
    </section>
  );
}
