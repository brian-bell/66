import { EditorConflict } from "../../components/ui/EditorConflict.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ChatProject, ProjectInput } from "../../../../shared/contracts/chat.ts";
import { attachmentsQuery } from "../../api/chat-content.ts";
import { ChatRequestError, conversationsQuery, memoriesQuery, projectsQuery, saveProject } from "../../api/chat.ts";

const emptyProject: ProjectInput = { name: "", conversationIds: [], memoryIds: [], fileIds: [] };

function Choices<Id extends number | string>({ label, choices, selected, onChange, limit }: {
  label: string;
  choices: { id: Id; label: string }[];
  selected: Id[];
  onChange: (selection: Id[]) => void;
  limit: number;
}) {
  return <details className="project-choices">
    <summary>{label} ({selected.length} selected)</summary>
    {choices.length > 0 ? <div>
      {choices.map(({ id, label }) => <label key={id}>
        <input type="checkbox" checked={selected.includes(id)} disabled={selected.length >= limit && !selected.includes(id)}
          onChange={(event) => onChange(event.target.checked ? [...selected, id] : selected.filter((item) => item !== id))} />
        {label}
      </label>)}
    </div> : <p className="muted">No items available.</p>}
  </details>;
}

function ProjectEditor({ initial, latest, onClose, onSave }: {
  initial?: ChatProject;
  latest?: ChatProject;
  onClose: () => void;
  onSave: () => void;
}) {
  const client = useQueryClient();
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState<ProjectInput>(initial ?? emptyProject);
  const chats = useQuery(conversationsQuery);
  const memories = useQuery(memoriesQuery);
  const files = useQuery(attachmentsQuery);
  const save = useMutation({
    mutationFn: (input: ProjectInput) => saveProject(input, base),
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey: projectsQuery.queryKey });
      client.setQueryData(projectsQuery.queryKey, result);
      onSave();
    },
    onError: async () => {
      await Promise.all([projectsQuery, memoriesQuery, attachmentsQuery].map(({ queryKey }) => client.invalidateQueries({ queryKey })));
    },
  });
  const stale = base !== undefined && base.revision !== latest?.revision;
  function update(change: Partial<ProjectInput>) {
    setDraft((current) => ({ ...current, ...change }));
    save.reset();
  }
  const loaded = chats.data && memories.data && files.data;
  const failed = chats.isError || memories.isError || files.isError;
  const visibleChats = chats.data?.conversations.filter(({ kind, mode, projectId }) =>
    !kind && mode !== "temporary" && (!projectId || projectId === base?.id)) ?? [];
  const visibleChatIds = new Set(visibleChats.map(({ id }) => id));
  return <form className="project-editor" onSubmit={(event) => {
    event.preventDefault();
    if (draft.name.trim() && !stale && loaded && !save.isPending) {
      save.mutate({ name: draft.name.trim(), conversationIds: draft.conversationIds, memoryIds: draft.memoryIds, fileIds: draft.fileIds });
    }
  }}>
    <label>Project name<input required value={draft.name} disabled={save.isPending} maxLength={80}
      onChange={(event) => update({ name: event.target.value })} /></label>
    <fieldset disabled={save.isPending || Boolean(stale)}>
      <legend>Project sources</legend>
      {failed && <p role="alert">Couldn’t load project sources. <button type="button" onClick={() => {
        void chats.refetch();
        void memories.refetch();
        void files.refetch();
      }}>Try again</button></p>}
      {!failed && !loaded && <p role="status">Loading project sources…</p>}
      {loaded && <>
        <Choices label="Chats" selected={draft.conversationIds} limit={40}
          choices={[
            ...visibleChats.map(({ id, title }) => ({ id, label: title })),
            ...draft.conversationIds.filter((id) => !visibleChatIds.has(id)).map((id) => ({ id, label: "Hidden chat" })),
          ]}
          onChange={(conversationIds) => update({ conversationIds })} />
        <Choices label="Memories" selected={draft.memoryIds} limit={100}
          choices={memories.data.memories.filter(({ projectId }) => !projectId || projectId === base?.id)
            .map(({ id, text, topic }) => ({ id, label: topic ? `${topic} · ${text}` : text }))}
          onChange={(memoryIds) => update({ memoryIds })} />
        <Choices label="Files" selected={draft.fileIds} limit={40}
          choices={[
            ...files.data.files.map(({ id, name }) => ({ id, label: name })),
            ...draft.fileIds.filter((id) => !files.data.files.some((file) => file.id === id)).map((id) => ({ id, label: "Unavailable file" })),
          ]}
          onChange={(fileIds) => update({ fileIds })} />
      </>}
    </fieldset>
    {stale && latest && <EditorConflict message="This project changed. Choose which scope to edit."
      disabled={save.isPending || !loaded} resolve={(keepMine) => {
        setBase(latest);
        setDraft(keepMine ? {
          ...draft,
          memoryIds: draft.memoryIds.filter((id) => memories.data?.memories.some((memory) => memory.id === id)),
          fileIds: draft.fileIds.filter((id) => files.data?.files.some((file) => file.id === id)),
        } : latest);
        save.reset();
      }} />}
    {!stale && save.isError && <p role="alert">{save.error instanceof ChatRequestError ? save.error.message : "Couldn’t save the project."}</p>}
    <div className="project-actions">
      <button type="button" className="composer-action" disabled={save.isPending} onClick={onClose}>Cancel</button>
      {!stale && <button className="briefing-button" type="submit"
        disabled={!draft.name.trim() || save.isPending || !loaded}>Save project</button>}
    </div>
  </form>;
}

export function Projects() {
  const { data, isError, refetch } = useQuery(projectsQuery);
  const [editing, setEditing] = useState<ChatProject | "new">();
  const [saved, setSaved] = useState(false);
  function open(project: ChatProject | "new") {
    setEditing(project);
    setSaved(false);
  }
  function close() { setEditing(undefined); }
  function savedProject() { close(); setSaved(true); }
  return <section className="projects" aria-labelledby="projects-title">
    <h3 id="projects-title">Projects</h3>
    <p className="muted">Choose the chats, memories and files 66 can retrieve in a project chat.</p>
    {isError && <p role="alert">Couldn’t load projects. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
    {!data && !isError && <p role="status">Loading projects…</p>}
    {data && <>
      <ul>{data.projects.map((project) => <li key={project.id}>
        <div className="project-row">
          <div>
            <strong>{project.name}</strong>
            <p className="muted">{project.conversationIds.length} chats · {project.memoryIds.length} memories · {project.fileIds.length} files</p>
          </div>
          <div className="project-actions">
            <Link to="/chat/new" search={{ project: project.id }} className="composer-action">Start chat</Link>
            <button type="button" className="composer-action" disabled={editing !== undefined} onClick={() => open(project)}>Edit scope</button>
          </div>
        </div>
        {editing !== "new" && editing?.id === project.id && <ProjectEditor initial={editing} latest={project} onClose={close} onSave={savedProject} />}
      </li>)}</ul>
      {editing === "new" ? <ProjectEditor onClose={close} onSave={savedProject} />
        : <button className="briefing-button" type="button" disabled={editing !== undefined} onClick={() => open("new")}>New project</button>}
      {saved && <p role="status">Project saved.</p>}
    </>}
  </section>;
}
