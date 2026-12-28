import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { MemoryList } from "../../../../shared/contracts/chat.ts";
import { retrievedContextQuery } from "../../api/chat.ts";

type Memory = MemoryList["memories"][number];
const memoryDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export const memoryTopicLength = 80;
export const memoryTextLength = 1000;

function normalizeTopic(topic: string) {
  return topic.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

export function memoryConflict(memories: Memory[] | undefined, kind: "preference" | "decision", topic: string, projectId?: string) {
  if (!topic.trim()) return undefined;
  return memories?.find((memory) => memory.kind === kind && memory.projectId === projectId
    && memory.topic && normalizeTopic(memory.topic) === normalizeTopic(topic));
}

export function MemoryFields({ kind, topic, onKind, onTopic, disabled }: {
  kind: "preference" | "decision";
  topic: string;
  onKind: (kind: "preference" | "decision") => void;
  onTopic: (topic: string) => void;
  disabled?: boolean;
}) {
  return <div className="memory-fields">
    <label>Memory type
      <select value={kind} disabled={disabled} onChange={(event) => onKind(event.target.value === "decision" ? "decision" : "preference")}>
        <option value="preference">Preference</option>
        <option value="decision">Decision</option>
      </select>
    </label>
    <label>Topic (optional)
      <input value={topic} maxLength={memoryTopicLength} disabled={disabled} onChange={(event) => onTopic(event.target.value)} />
    </label>
  </div>;
}

export function MemoryDetails({ memory, scope }: { memory: Memory; scope?: string }) {
  const timestamp = memory.source?.timestamp ?? memory.createdAt;
  return <small className="memory-details muted">
    {memory.kind && <span>{memory.kind === "decision" ? "Decision" : "Preference"}</span>}
    {scope && <span>{scope}</span>}
    {timestamp !== undefined && <time dateTime={new Date(timestamp).toISOString()}>{memoryDate.format(timestamp)}</time>}
    {memory.source && <Link to="/chat/$threadId" params={{ threadId: String(memory.source.conversationId) }}
      search={{ entry: memory.source.entryId }}>Source message</Link>}
  </small>;
}

export function RetrievedContext({ threadId, entryId }: { threadId: number; entryId: number }) {
  const [open, setOpen] = useState(false);
  const { data, isError, refetch } = useQuery({ ...retrievedContextQuery(threadId, entryId), enabled: open });
  return <details className="retrieved-context" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Why did 66 remember this?</summary>
    {open && (isError ? <p role="alert">Couldn’t load context. <button type="button" onClick={() => void refetch()}>Try again</button></p>
      : data ? data.memories.length === 0 ? <p>66 used no saved memories for this reply.</p>
        : <ul>{data.memories.map((memory) => <li key={memory.id}>
          <p className="plain-text">{memory.text}</p>
          <MemoryDetails memory={memory} scope={memory.scope === "project" ? "Project" : "Personal"} />
          <p className="muted">{memory.reason}</p>
        </li>)}</ul>
      : <p role="status">Loading context…</p>)}
  </details>;
}
