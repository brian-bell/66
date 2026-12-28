import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Download, FileText, X } from "lucide-react";
import {
  chatFileTypes, isChatImage, maxChatFilePages, maxChatFiles, type ChatFile, type UploadedChatFile,
} from "../../../../shared/contracts/chat-files.ts";
import { maxArtifactTextLength, type ArtifactSummary, type ReviseArtifact } from "../../../../shared/contracts/chat-artifacts.ts";
import {
  artifactsQuery, attachmentImage, attachmentType, deleteAttachment, downloadAttachment, getArtifact, reviseArtifact, uploadAttachment,
} from "../../api/chat-content.ts";
import { ChatRequestError } from "../../api/chat.ts";
import "./chat-content.css";

export function AttachmentPicker({ files, images, disabled, onChange, onBusy, input }: {
  files: UploadedChatFile[]; images: boolean; disabled: boolean;
  onChange: (files: UploadedChatFile[]) => void; onBusy: (busy: boolean) => void; input: RefObject<HTMLInputElement | null>;
}) {
  const running = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<File[]>([]);
  const [pages, setPages] = useState<Record<number, string>>({});
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => () => running.current?.abort(), []);

  function select(selected: File[]) {
    if (disabled || busy || !selected.length) return;
    if (files.length + selected.length > maxChatFiles) {
      setStatus(`Attach up to ${maxChatFiles} files per message.`);
      return;
    }
    setPending(selected);
    setPages({});
    setStatus("");
    onBusy(true);
  }

  useEffect(() => {
    const drop = (event: DragEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".composer") || !event.dataTransfer?.files.length) return;
      event.preventDefault();
      select(Array.from(event.dataTransfer.files));
    };
    const paste = (event: ClipboardEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".composer")) return;
      const pasted = Array.from(event.clipboardData?.files ?? []);
      const text = event.clipboardData?.getData("text/plain");
      if (pasted.length || (text && text.length > 8000)) {
        event.preventDefault();
        select(pasted.length ? pasted : [new File([text!], "Pasted text.txt", { type: "text/plain" })]);
      }
    };
    document.addEventListener("drop", drop);
    document.addEventListener("paste", paste);
    return () => {
      document.removeEventListener("drop", drop);
      document.removeEventListener("paste", paste);
    };
  });

  async function upload() {
    if (running.current) return;
    let selections: (number[] | undefined)[];
    try {
      selections = pending.map((_, index) => pdfPages(pages[index]));
    } catch (error) {
      setStatus((error as Error).message);
      return;
    }
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setStatus("");
    const saved: UploadedChatFile[] = [];
    const remaining: File[] = [];
    const remainingPages: Record<number, string> = {};
    const errors: string[] = [];
    try {
      for (const [index, file] of pending.entries()) {
        if (controller.signal.aborted) break;
        try {
          saved.push(await uploadAttachment(file, images, selections[index], AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])));
        } catch (error) {
          if (controller.signal.aborted) break;
          if (pages[index]) remainingPages[remaining.length] = pages[index]!;
          remaining.push(file);
          errors.push(`${file.name} — ${(error as Error).message}`);
        }
      }
      if (controller.signal.aborted) {
        await Promise.allSettled(saved.map(({ id }) => deleteAttachment(id)));
        setPending([]);
        setStatus("Upload cancelled.");
      } else {
        onChange([...files, ...saved]);
        setPending(remaining);
        setPages(remainingPages);
        setStatus(errors.join("\n"));
      }
    } finally {
      running.current = null;
      setBusy(false);
      onBusy(!controller.signal.aborted && remaining.length > 0);
    }
  }

  return <div className="chat-attachments" hidden={!files.length && !pending.length && !status}>
    {files.map((file) => <details key={file.id}>
      <summary><FileText /> {file.name} · Model preview</summary>
      {file.preview.kind === "text" ? <>
        {file.preview.pages && <small>PDF pages {file.preview.pages.join(", ")} of {file.preview.pageCount}</small>}
        {file.preview.truncated && <small>Partial text</small>}
        <pre>{file.preview.text}</pre>
      </> : <AttachmentImage file={file} />}
      <button type="button" className="composer-action" disabled={disabled || busy} onClick={() => {
        setBusy(true);
        onBusy(true);
        deleteAttachment(file.id).then(() => onChange(files.filter(({ id }) => id !== file.id)), (error: Error) => setStatus(error.message))
          .finally(() => { setBusy(false); onBusy(pending.length > 0); });
      }}><X /> Remove file</button>
    </details>)}
    {pending.length > 0 && <div className="attachment-selection">
      {pending.map((file, index) => <div key={`${index}-${file.name}`}>
        {file.name}
        {attachmentType(file) === "application/pdf" && <label>Pages
          <input placeholder="First pages" aria-label={`Pages for ${file.name}`} disabled={busy}
            value={pages[index] ?? ""} onChange={(event) => setPages({ ...pages, [index]: event.target.value })} />
        </label>}
      </div>)}
      <button type="button" className="composer-action" disabled={busy} onClick={() => void upload()}>
        {busy ? "Preparing preview…" : "Prepare model preview"}
      </button>
      <button type="button" className="composer-action" onClick={() => {
        if (running.current) running.current.abort();
        else { setPending([]); onBusy(false); setStatus(""); }
      }}>Cancel upload</button>
    </div>}
    {status && <p role="status" className="plain-text">{status}</p>}
    <input hidden multiple type="file" ref={input} aria-label="Choose files" accept={chatFileTypes.filter((type) => images || !isChatImage(type)).join(",")}
      onChange={(event) => { select(Array.from(event.target.files ?? [])); event.target.value = ""; }} />

  </div>;
}

function pdfPages(raw?: string) {
  if (!raw?.trim()) return;
  const values = new Set<number>();
  for (const token of raw.split(",")) {
    const match = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(token.trim());
    if (!match) throw new Error("Enter PDF pages as numbers or ranges, for example 1, 3-5.");
    const first = Number(match[1]);
    const last = Number(match[2] ?? first);
    if (!first || last < first || last - first >= maxChatFilePages || last > 10_000) {
      throw new Error(`Select up to ${maxChatFilePages} PDF pages.`);
    }
    for (let page = first; page <= last; page++) values.add(page);
  }
  if (values.size > maxChatFilePages) throw new Error(`Select up to ${maxChatFilePages} PDF pages.`);
  return [...values].sort((a, b) => a - b);
}

function AttachmentImage({ file }: { file: ChatFile }) {
  const image = useQuery({
    queryKey: ["attachment-image", file.id],
    queryFn: ({ signal }) => attachmentImage(file.id, signal),
    retry: false,
  });
  if (image.isError) return <small>Image unavailable</small>;
  return image.data ? <img className="message-image" src={image.data} alt={file.name} /> : <small>Loading preview…</small>;
}

export function SentAttachment({ file }: { file: ChatFile }) {
  const client = useQueryClient();
  const [status, setStatus] = useState("");
  const [deleted, setDeleted] = useState(false);
  const remove = useMutation({ mutationFn: () => deleteAttachment(file.id), onSuccess: () => {
    setDeleted(true);
    client.removeQueries({ queryKey: ["attachment-image", file.id] });
  }, onError: (error: Error) => setStatus(error.message) });
  return <details className="sent-attachment">
    <summary><FileText /> {file.name}</summary>
    {deleted ? <small>File deleted</small> : <>
      {isChatImage(file.mimeType) && <AttachmentImage file={file} />}
      <button type="button" className="composer-action" onClick={() => {
        setStatus("");
        void downloadAttachment(file.id, file.name).catch((error: Error) => setStatus(error.message));
      }}><Download /> Download file</button>
      <button type="button" className="composer-action" disabled={remove.isPending} onClick={() => {
        if (window.confirm(`Delete ${file.name} from 66?`)) remove.mutate();
      }}>Delete file</button>
    </>}
    {status && <small role="alert">{status}</small>}
  </details>;
}

export function ArtifactEditor({ threadId, artifact, onClose }: { threadId: number; artifact: ArtifactSummary; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const client = useQueryClient();
  const [edit, setEdit] = useState<{ baseRevision: number; text: string }>();
  const [saved, setSaved] = useState<ArtifactSummary["current"]>();
  const [notice, setNotice] = useState("");
  const [rejectedBase, setRejectedBase] = useState<number>();
  const detail = useQuery({
    queryKey: ["artifact", threadId, artifact.id],
    queryFn: ({ signal }) => getArtifact(threadId, artifact.id, signal),
    refetchInterval: 3000,
  });
  const save = useMutation({
    mutationFn: (input: ReviseArtifact) => reviseArtifact(threadId, artifact.id, input),
    onSuccess: (updated) => {
      setSaved(updated.current);
      setEdit(undefined);
      setNotice("");
      setRejectedBase(undefined);
      void client.invalidateQueries({ queryKey: artifactsQuery(threadId).queryKey });
      void detail.refetch();
    },
    onError: (error: Error, input) => {
      setNotice(error.message);
      if (error instanceof ChatRequestError && error.status === 409) {
        setRejectedBase(input.baseRevision);
        void detail.refetch();
      }
    },
  });
  const latest = [detail.data?.current, saved].reduce<ArtifactSummary["current"]>((current, incoming) =>
    incoming && incoming.revision > current.revision ? incoming : current, artifact.current);
  const text = edit?.text ?? latest.text;
  const conflict = edit !== undefined && edit.baseRevision < latest.revision;
  const waitingForLatest = rejectedBase !== undefined && latest.revision <= rejectedBase;
  const blocked = save.isPending || conflict || waitingForLatest;
  const status = conflict ? "This output changed on another device. Review the latest revision before saving."
    : notice || (saved?.revision === latest.revision && !edit ? `Revision ${latest.revision} saved.` : "");
  useEffect(() => { dialog.current?.showModal(); }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!blocked && edit?.text.trim()) save.mutate({ ...edit, requestId: crypto.randomUUID() });
  }

  return <dialog ref={dialog} className="artifact-editor" onClose={onClose} aria-label={artifact.title}>
    <form onSubmit={submit}>
      <header><h2>{artifact.title}</h2><button type="button" aria-label="Close output" onClick={() => dialog.current?.close()}><X /></button></header>
      <label>Output text
        <textarea value={text} maxLength={maxArtifactTextLength} disabled={save.isPending} onChange={(event) => {
          const value = event.target.value;
          setEdit(value === latest.text ? undefined : { baseRevision: edit?.baseRevision ?? latest.revision, text: value });
          setNotice("");
        }} />
      </label>
      <p role="status">{status}</p>
      {conflict && <section>
        <details open><summary>Current saved revision {latest.revision}</summary><pre>{latest.text}</pre></details>
        <button type="button" onClick={() => {
          setEdit(undefined); setNotice("");
        }}>Load saved version</button>
        <button type="button" onClick={() => {
          setEdit({ ...edit, baseRevision: latest.revision });
          setNotice("Review your edit, then save it as a new revision.");
        }}>Keep my edit</button>
      </section>}
      <button type="submit" disabled={blocked || !edit?.text.trim()}>Save revision</button>
      {detail.data && <details><summary>Revision history</summary>
        {detail.data.revisions.map((revision) => <details key={revision.revision}>
          <summary>Revision {revision.revision} · {new Date(revision.createdAt).toLocaleString()}</summary>
          <pre>{revision.text}</pre>
          {revision.revision !== latest.revision && <button type="button" disabled={blocked} onClick={() => {
            if (edit && !window.confirm("Replace your unsaved edit with this revision?")) return;
            save.mutate({ baseRevision: latest.revision, requestId: crypto.randomUUID(), undoRevision: revision.revision });
          }}>Restore this revision</button>}
        </details>)}
      </details>}
    </form>
  </dialog>;
}
