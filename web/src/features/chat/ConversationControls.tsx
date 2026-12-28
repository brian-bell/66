import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import {
  maxMessageLength, type ChatControl, type ChatControlItem, type ChatControls, type ChatMessage, type ChatRevision,
  type Transcript,
} from "../../../../shared/contracts/chat.ts";
import { chatContext, searchChat, updateChatControls } from "../../api/chat.ts";

type Change = (change: ChatControl) => void;

function QueuedItem({ item, change, busy }: { item: ChatControlItem; change: Change; busy: boolean }) {
  const [edit, setEdit] = useState<string>();
  return <li>
    {edit === undefined ? <>
      <strong>{item.kind === "steer" ? "Queued correction" : "Queued follow-up"}</strong>
      <p className="plain-text">{item.text}</p>
      <button type="button" onClick={() => setEdit(item.text)} disabled={busy}>Edit queued message</button>
      <button type="button" onClick={() => change({ action: "cancel", requestId: item.requestId })} disabled={busy}>Cancel queued message</button>
    </> : <>
      <textarea aria-label="Edit queued message" maxLength={maxMessageLength} value={edit} onChange={(event) => setEdit(event.target.value)} />
      <button type="button" disabled={busy || !edit.trim()} onClick={() => {
        change({ action: "edit", requestId: item.requestId, text: edit });
        setEdit(undefined);
      }}>Save queued message</button>
      <button type="button" onClick={() => setEdit(undefined)}>Close editor</button>
    </>}
  </li>;
}

export function ConversationQueue({ controls, threadId }: { controls: ChatControls; threadId: number }) {
  const mutation = useMutation({ mutationFn: (change: ChatControl) => updateChatControls(threadId, change) });
  const queued = controls.items.filter(({ status }) => status === "queued");
  if (!queued.length) return null;
  return <details className="chat-controls" open>
    <summary>{controls.paused ? "Queue paused" : "Queued messages"} ({queued.length})</summary>
    <ul>{queued.map((item) => <QueuedItem key={item.requestId} item={item} busy={mutation.isPending}
      change={(change) => mutation.mutate(change)} />)}</ul>
    {controls.paused && <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate({ action: "resume" })}>Resume queue</button>}
    {mutation.isError && <p role="alert">{mutation.error.message}</p>}
  </details>;
}

export function MessageActions({ message, revise, quote, saveOutput, busy, context }: {
  message: ChatMessage; revise?: (action: ChatRevision["action"], text?: string) => void;
  quote?: () => void; saveOutput?: (kind: "draft" | "comparison") => void; busy: boolean; context?: ReactNode;
}) {
  const [text, setText] = useState<string>();
  if (!message.text.trim()) return null;
  return <details className="message-actions">
    <summary aria-label={message.role === "user" ? "Your message actions" : "Reply actions"}>Actions</summary>
    {quote && <button type="button" onClick={quote}>Quote</button>}
    {revise && <>
      <button type="button" disabled={busy} onClick={() => revise("branch")}>Branch here</button>
      {message.role === "assistant" ? <button type="button" disabled={busy} onClick={() => revise("regenerate")}>Regenerate reply</button>
        : <button type="button" disabled={busy} onClick={() => setText(message.text)}>Edit in new branch</button>}
    </>}
    {saveOutput && message.role === "assistant" && <>
      <button type="button" disabled={busy} onClick={() => saveOutput("draft")}>Save as draft</button>
      <button type="button" disabled={busy} onClick={() => saveOutput("comparison")}>Save as comparison</button>
    </>}
    {context}
    {text !== undefined && <div>
      <textarea aria-label="Edit message in new branch" value={text} maxLength={maxMessageLength} onChange={(event) => setText(event.target.value)} />
      <button type="button" disabled={busy || !text.trim()} onClick={() => revise?.("edit", text)}>Send edit</button>
      <button type="button" onClick={() => setText(undefined)}>Cancel edit</button>
    </div>}
  </details>;
}

export function ConversationSearch({ threadId, onOpen }: { threadId: number; onOpen: (result: Transcript, id: number) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Transcript>();
  const search = useMutation({
    mutationFn: ({ value, before }: { value: string; before?: number }) => searchChat(threadId, value, before),
    onSuccess: (page, { before }) => setResults((current) => before && current
      ? { ...page, messages: [...current.messages, ...page.messages] } : page),
  });
  const open = useMutation({
    mutationFn: (id: number) => chatContext(threadId, id),
    onSuccess: (page, id) => { onOpen(page, id); setResults(undefined); },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (query.trim() && !search.isPending) search.mutate({ value: query.trim() });
  }

  return <details className="chat-controls">
    <summary>Search messages</summary>
    <form onSubmit={submit}>
      <input aria-label="Search conversation" type="search" value={query} maxLength={200}
        onChange={(event) => { setQuery(event.target.value); setResults(undefined); }} />
      <button type="submit" disabled={!query.trim() || search.isPending}>Search</button>
    </form>
    {results && <>
      {!results.messages.length && <p>No matching messages.</p>}
      <ul>{results.messages.map((message) => <li key={message.id}>
        <button type="button" disabled={open.isPending} onClick={() => open.mutate(message.id)}>
          {message.text.length > 180 ? message.text.slice(0, 180) + "…" : message.text}
        </button>
      </li>)}</ul>
      {results.earlier && results.messages.length > 0 && <button type="button" disabled={search.isPending} onClick={() =>
        search.mutate({ value: query.trim(), before: Math.min(...results.messages.map(({ id }) => id)) })}>Earlier matches</button>}
    </>}
    {(search.isError || open.isError) && <p role="alert">Couldn’t load the messages. Try again.</p>}
  </details>;
}
