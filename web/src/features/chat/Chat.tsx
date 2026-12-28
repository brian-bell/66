import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, BookmarkPlus, Brain, CalendarDays, Ellipsis, ImagePlus, Paperclip, Square, Trash2, X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { maxMessageLength, type ChatControl, type ChatMessage, type ChatRevision, type ConversationSummary, type Transcript, type Turn } from "../../../../shared/contracts/chat.ts";
import { morningBriefingId } from "../../../../shared/contracts/routine.ts";
import type { BriefingReference } from "../../../../shared/contracts/briefing.ts";
import { briefingRun, briefingRuns } from "../../api/briefing.ts";
import { capabilitiesQuery, chatContext, ChatRequestError, conversationsQuery, projectsQuery, rememberThread, reviseChat, retryTurn, stopTurn, submitTurn, transcriptKey, updateChatControls } from "../../api/chat.ts";
import { artifactsQuery, createArtifact, deleteAttachment } from "../../api/chat-content.ts";
import { maxChatFiles, type UploadedChatFile } from "../../../../shared/contracts/chat-files.ts";
import type { ArtifactKind, ArtifactSummary } from "../../../../shared/contracts/chat-artifacts.ts";
import { ArtifactEditor, AttachmentPicker, SentAttachment } from "./ChatContent.tsx";
import { ConversationQueue, ConversationSearch, MessageActions } from "./ConversationControls.tsx";
import { skillRunQuery, skillWorking } from "../../api/skill.ts";
import { Banner } from "../../components/ui/Banner.tsx";
import { blackAndGold } from "../../themes/black-and-gold/theme.ts";
import { Briefing, briefingLabel } from "../briefing/Briefing.tsx";
import { SkillDraftCard } from "../skills/SkillDraftCard.tsx";
import { SkillRun, SkillRunProgress } from "../skills/SkillRun.tsx";
import { SkillRunCard } from "../skills/SkillRunCard.tsx";
import { WatchDraftCard } from "../watches/WatchDraftCard.tsx";
import { Reply } from "./Reply.tsx";
import { ReplyActivity } from "./ReplyActivity.tsx";
import { RetrievedContext } from "./MemoryDetails.tsx";
import { SaveMemory } from "./SaveMemory.tsx";
import { RoutineDraftCard } from "./RoutineDraftCard.tsx";
import { imageSource, readImage } from "./image.ts";
import { useHistory } from "./useHistory.ts";
import { useChatStream } from "./useChatStream.ts";
import { useDraft } from "./useDraft.ts";

function Speaker({ role }: { role: ChatMessage["role"] }) {
  return <span className="speaker">
    {role === "assistant" && <img src={blackAndGold.logo} alt="" />}
    {role === "user" ? "You" : "66"}
  </span>;
}

const Message = memo(function Message({ message, threadId, remember, actions, control }: {
  message: ChatMessage;
  threadId?: number;
  remember?: (message: ChatMessage) => void;
  actions?: React.ReactNode;
  control?: "applied" | "sent";
}) {
  const canSave = remember && !!message.text.trim();
  return (
    <li className={`message ${message.role}`} data-entry-id={message.id > 0 ? message.id : undefined} tabIndex={-1}>
      <Speaker role={message.role} />
      {remember && canSave && <button type="button" className="icon-button save-memory" aria-label="Save to memories"
        aria-haspopup="dialog" title="Save to memories" onClick={() => remember(message)}>
        <BookmarkPlus />
      </button>}
      {message.image && <img className="message-image" src={imageSource(message.image)} alt="Attached image" />}
      {message.parts?.items.map(({ id, file }) => file && <SentAttachment key={id} file={file} />)}
      {message.briefing && <small className="briefing-reference muted">Briefing · {briefingLabel(message.briefing)}</small>}
      {message.skillOffer && threadId !== undefined ? <SkillRunCard threadId={threadId} entryId={message.id} />
        : message.skillDraft && threadId !== undefined ? <SkillDraftCard threadId={threadId} entryId={message.id} />
        : message.skillReport ? <SkillRun {...message.skillReport} />
        : message.routineDraft && threadId !== undefined ? <RoutineDraftCard threadId={threadId} entryId={message.id} />
        : message.watchDraft && threadId !== undefined ? <WatchDraftCard threadId={threadId} entryId={message.id} />
        : message.role === "user" ? <div className="plain-text">{message.text}</div> : <Reply text={message.text} />}
      {control && <small className="muted">{control === "applied" ? "Correction applied" : "Queued message sent"}</small>}
      {message.incomplete && <small className="muted">{message.completion === "stopped" ? "Stopped reply"
        : message.completion === "failed" ? "Failed reply" : "Incomplete reply"}</small>}
      {actions}
    </li>
  );
});

const progressLabels = {
  idle: "",
  running: "",
  interrupted: "Reply interrupted by a restart.",
  failed: "66 couldn’t finish the reply. Send a message to try again.",
};

const threadRoute = getRouteApi("/chat/$threadId");
const newRoute = getRouteApi("/chat/new");

export function CurrentChat() {
  const thread = threadRoute.useLoaderData();
  const { briefing, entry } = threadRoute.useSearch();
  return <Chat key={`${thread.id}:${briefing ?? ""}`} thread={thread} linkedBriefingId={briefing} sourceEntryId={entry} />;
}

export function NewChat() {
  const { mode, project } = newRoute.useSearch();
  return <Chat key={mode ?? project ?? "new"} mode={mode ?? (project ? "project" : undefined)} projectId={project} />;
}

function Chat({ thread, linkedBriefingId, sourceEntryId, mode = thread?.mode, projectId = thread?.projectId }: {
  thread?: ConversationSummary;
  linkedBriefingId?: string;
  sourceEntryId?: number;
  mode?: ConversationSummary["mode"];
  projectId?: string;
}) {
  const threadId = thread?.id;
  const isBriefing = thread?.kind === "briefing";
  const isSkill = thread?.kind === "skill";
  const temporary = mode === "temporary";
  const { data: available } = useQuery({ ...capabilitiesQuery, enabled: !thread?.kind });
  const capabilities = thread?.kind || temporary ? undefined : available;
  const projects = useQuery({
    ...projectsQuery,
    enabled: Boolean(available?.privateContext && (threadId === undefined || projectId)),
  });
  const project = projects.data?.projects.find(({ id }) => id === projectId);
  const fileInput = useRef<HTMLInputElement>(null);
  const skill = useQuery({ ...skillRunQuery(threadId ?? 0), enabled: isSkill });
  const runs = useQuery({ ...briefingRuns(threadId ?? 0), enabled: isBriefing });
  const linked = useQuery({
    ...briefingRun(threadId ?? 0, linkedBriefingId ?? ""),
    enabled: isBriefing && Boolean(linkedBriefingId),
  });
  const [selectedBriefing, setSelectedBriefing] = useState<BriefingReference>();
  const { transcript, connection, progress } = useChatStream(threadId);
  const { draft, setDraft } = useDraft(thread, temporary, projectId);
  const [filesBusy, setFilesBusy] = useState(false);
  const [editingArtifact, setEditingArtifact] = useState<ArtifactSummary>();
  const [context, setContext] = useState<{ page: Transcript; id: number }>();
  const source = useQuery({
    queryKey: ["chat", threadId, "source", sourceEntryId],
    queryFn: ({ signal }) => chatContext(threadId!, sourceEntryId!, signal),
    enabled: threadId !== undefined && sourceEntryId !== undefined,
  });
  const artifacts = useQuery({ ...artifactsQuery(threadId ?? 0), enabled: Boolean(capabilities?.artifacts && threadId !== undefined) });
  const files = draft.files ?? [];
  const preview = useMemo(() => draft.image && imageSource(draft.image), [draft.image]);
  const [notice, setNotice] = useState("");
  const [remembering, setRemembering] = useState<ChatMessage>();
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const client = useQueryClient();
  const navigate = useNavigate();
  const submit = useMutation({
    mutationFn: (turn: Turn) => submitTurn(turn, threadId, capabilities?.conversationControls ?? capabilities === undefined,
      mode ? { mode, projectId } : undefined),
    networkMode: "always",
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: conversationsQuery.queryKey });
      if (isSkill && threadId !== undefined) void client.invalidateQueries({ queryKey: skillRunQuery(threadId).queryKey });
    },
  });
  const control = useMutation({
    mutationFn: (change: ChatControl) => updateChatControls(threadId!, change),
    onSuccess: (_value, change) => {
      if ("text" in change) setDraft((current) => current.text.trim() === change.text ? { ...current, text: "", pending: undefined } : current);
      setNotice("");
    },
    onError: (error) => setNotice(error.message),
  });
  const revision = useMutation({
    mutationFn: (change: ChatRevision) => reviseChat(threadId!, change),
    onSuccess: ({ conversationId }) => {
      void client.invalidateQueries({ queryKey: conversationsQuery.queryKey });
      if (conversationId !== threadId) void navigate({ to: "/chat/$threadId", params: { threadId: String(conversationId) } });
    },
    onError: (error) => setNotice(error.message),
  });
  const saveArtifact = useMutation({
    mutationFn: ({ message, kind }: { message: ChatMessage; kind: ArtifactKind }) => createArtifact(threadId!, {
      sourceTurnId: message.id, kind, title: kind === "draft" ? "Draft reply" : "Comparison",
      text: message.text, requestId: crypto.randomUUID(),
    }),
    onSuccess: (artifact) => {
      setEditingArtifact(artifact);
      void artifacts.refetch();
    },
    onError: (error) => setNotice(error.message),
  });
  const stop = useMutation({
    mutationFn: ({ id, submissionId }: { id: number; submissionId: number }) => stopTurn(id, submissionId),
    networkMode: "always",
  });
  const attach = useMutation({
    mutationFn: readImage,
    networkMode: "always",
    onSuccess: (image) => {
      setDraft((current) => ({ ...current, image, pending: undefined }));
      setNotice("");
      composer.current?.focus();
    },
    onError: (error) => setNotice(error.message),
  });
  const retry = useMutation({
    mutationFn: ({ id, submissionId }: { id: number; submissionId: number }) => retryTurn(id, { submissionId }),
    networkMode: "always",
    retry: false,
  });
  const scroll = useRef<HTMLElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const pinned = useRef(!linkedBriefingId);

  const history = useHistory(threadId, transcript, scroll, pinned);
  const lastBeforeSend = useRef<number | undefined>(undefined);
  const entryId = submit.data?.entryId;
  const acknowledged = entryId !== undefined && !transcript?.messages.some((message) => message.id >= entryId);
  const echo = (acknowledged || submit.isPending && transcript?.messages.at(-1)?.id === lastBeforeSend.current)
    ? submit.variables : undefined;
  const active = progress.status === "running" ? progress.activeSubmissionId : undefined;
  const stopping = stop.isPending || stop.isSuccess && active !== undefined && stop.variables.submissionId === active;
  const busy = acknowledged || progress.status === "running" || skillWorking(skill.data);
  const text = draft.text.trim() || (draft.image ? "Describe this image" : files.length ? "Review these attachments." : "");
  const canControl = threadId !== undefined && available?.conversationControls && active !== undefined && connection === "connected";
  const canSendControl = Boolean(canControl && draft.text.trim() && !files.length && !draft.image && !filesBusy && !control.isPending);
  const latest = runs.data?.find((run) => run.status === "completed");
  const pendingBriefingId = draft.pending?.text === text ? draft.pending?.briefingRequestId : undefined;
  const linkedTarget = linked.data?.status === "completed" ? linked.data.requestId : undefined;
  const defaultTarget = linkedBriefingId ? linkedTarget : pendingBriefingId ?? latest?.requestId;
  const activeBriefingId = isBriefing ? selectedBriefing?.requestId ?? defaultTarget : undefined;
  const activeBriefing = selectedBriefing ?? (activeBriefingId === linked.data?.requestId
    ? linked.data : runs.data?.find(({ requestId }) => requestId === activeBriefingId));
  const blocked = (threadId !== undefined && connection !== "connected") ||
    submit.isPending || attach.isPending || filesBusy || retry.isPending || busy || (isBriefing && !activeBriefingId) || (isSkill && skill.isPending)
    || (threadId === undefined && mode !== undefined && (!available?.privateContext || (mode === "project" && !project)));
  const retryId = progress.retrySubmissionId;
  const retryError = retry.isError && retry.variables?.submissionId === retryId ? retry.error : null;
  const retryUnavailable = retryError instanceof ChatRequestError && retryError.status === 409;
  const showRetry = retryId !== undefined && connection === "connected" && !retryUnavailable
    && !(retry.isSuccess && retry.variables.submissionId === retryId);
  const connecting = threadId !== undefined && connection === "connecting";
  const reconnecting = threadId !== undefined && connection === "reconnecting";
  const showActivity = !connecting && !reconnecting && (submit.isPending || acknowledged || progress.status === "running");
  const replyStatus = progress.historySummaryFailed
    ? "66 couldn’t summarize this chat. Send a message to continue. Your history stays, but 66 may use less of it."
    : progress.stopped ? "Reply stopped." : progressLabels[progress.status];
  const status = connecting ? "Connecting to chat…"
    : reconnecting ? "Connection lost. Reconnecting…"
    : stop.isError && stop.variables.submissionId === active ? "Couldn’t stop the reply. Try again."
    : attach.isPending ? "Opening image…"
    : retry.isPending ? "Retrying…"
    : retryUnavailable ? "That reply can no longer be retried."
    : retryError ? "Couldn’t confirm the retry."
    : notice || (showActivity ? "" : replyStatus);
  const statusTone = reconnecting || notice || (!retry.isPending && (progress.status === "interrupted" || progress.status === "failed"))
    ? "attention" : connecting || submit.isPending || retry.isPending || busy ? "working" : undefined;
  const continueId = transcript?.messages.at(-1)?.completion === "length" ? transcript.messages.at(-1)?.id : undefined;
  const controls = progress.controls;
  const visibleContext = context ?? (source.data && sourceEntryId !== undefined ? { id: sourceEntryId, page: source.data } : undefined);
  const visibleTranscript = visibleContext?.page ?? transcript;
  const empty = !echo && !isBriefing && !isSkill && !progress.partial && (threadId === undefined || transcript?.messages.length === 0);
  const { data: threads } = useQuery({ ...conversationsQuery, enabled: empty && !mode });
  const morning = threads?.conversations.find((item) => item.routineId === morningBriefingId);
  const { data: morningRuns } = useQuery({ ...briefingRuns(morning?.id ?? 0), enabled: empty && !mode && morning !== undefined });
  const recentBriefing = morningRuns?.find((run) => {
    const age = Date.now() - Date.parse(run.requestedAt);
    return run.status === "completed" && age >= 0 && age < 24 * 60 * 60 * 1000;
  });
  const hasMessages = Boolean(echo || transcript?.messages.length || progress.partial);
  const showJump = awayFromLatest && hasMessages;

  useEffect(() => {
    if (threadId !== undefined && !temporary) rememberThread(threadId);
  }, [threadId, temporary]);

  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!visibleContext && hasMessages && pinned.current && pane) pane.scrollTop = pane.scrollHeight;
  }, [visibleContext, hasMessages, transcript, progress.partial, echo]);

  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!hasMessages || !pane) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) pane.scrollTop = pane.scrollHeight;
      else if (pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120) {
        pinned.current = true;
        setAwayFromLatest(false);
      }
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [hasMessages]);

  useLayoutEffect(() => {
    const target = context?.id ?? (source.data ? sourceEntryId : undefined);
    if (target === undefined) return;
    pinned.current = false;
    const message = scroll.current?.querySelector<HTMLElement>(`[data-entry-id="${target}"]`);
    message?.scrollIntoView({ block: "center" });
    message?.focus({ preventScroll: true });
  }, [context, source.data, sourceEntryId]);

  function submitControl(action: "steer" | "queue") {
    if (!canSendControl || active === undefined) return;
    const text = draft.text.trim();
    const requestId = draft.pending?.text === text ? draft.pending.requestId : crypto.randomUUID();
    setDraft({ ...draft, pending: { text, requestId } });
    if (action === "steer") control.mutate({ action, requestId, targetSubmissionId: active, text });
    else control.mutate({ action, requestId, text });
  }

  function setFiles(attached: UploadedChatFile[]) {
    setDraft((current) => ({ ...current, files: attached, pending: undefined }));
  }

  function revise(message: ChatMessage, action: ChatRevision["action"], text?: string) {
    setNotice("");
    revision.mutate({ action, entryId: message.id, requestId: crypto.randomUUID(), text });
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSendControl) { submitControl("steer"); return; }
    if (blocked || !text) return;
    pinned.current = true;
    lastBeforeSend.current = transcript?.messages.at(-1)?.id;
    const turn: Turn = draft.pending?.text === text && draft.pending.briefingRequestId === activeBriefingId
      ? draft.pending : { text, requestId: crypto.randomUUID(), briefingRequestId: activeBriefingId,
        image: draft.image, effort: draft.effort, parts: files.length ? {
          version: 1, items: files.map(({ id }) => ({ type: "file", id })),
        } : undefined };
    setDraft({ ...draft, pending: turn });
    setNotice("");
    submit.mutate(turn, {
      onSuccess: ({ conversationId, entryId }) => {
        pinned.current = true;
        setAwayFromLatest(false);
        const pane = scroll.current;
        if (pane) pane.scrollTop = pane.scrollHeight;
        setDraft((current) => current.text === draft.text ? { text: "" } : { text: current.text });
        if (threadId === undefined) {
          if (entryId !== undefined) client.setQueryData(transcriptKey(conversationId), {
            messages: [{ id: entryId, role: "user", text, incomplete: false, image: turn.image, parts: files.length ? { version: 1, items: files.map((file) => ({ type: "file", id: file.id, file })) } : undefined }], earlier: false,
          });
          void navigate({ to: "/chat/$threadId", params: { threadId: String(conversationId) }, replace: true });
        }
      },
      onError: (error) => {
        if (error instanceof ChatRequestError && error.status === 409) {
          setNotice(isSkill || mode ? error.message : "The previous turn is still running. Your draft is available.");
        } else if (isBriefing && error instanceof ChatRequestError && (error.status === 404 || error.status === 422)) {
          setNotice("Select a saved briefing or run a new one to ask about its results.");
        } else if (error instanceof ChatRequestError && error.status < 500) {
          setNotice(mode ? error.message : "Couldn’t send the message. Try again.");
        } else {
          setNotice("Delivery is uncertain. Send the same message again to check delivery.");
        }
      },
    });
  }

  function selectBriefing(run?: BriefingReference) {
    setSelectedBriefing(run);
    setDraft((current) => ({ text: current.text }));
    setNotice("");
    if (!run && linkedBriefingId && threadId !== undefined) {
      void navigate({ to: "/chat/$threadId", params: { threadId: String(threadId) }, search: {}, replace: true });
    } else {
      composer.current?.focus();
    }
  }

  function returnToLatest() {
    setContext(undefined);
    if (sourceEntryId !== undefined && threadId !== undefined) {
      void navigate({ to: "/chat/$threadId", params: { threadId: String(threadId) }, search: { briefing: linkedBriefingId }, replace: true });
    }
    pinned.current = true;
  }

  return (
    <>
      <main id="main" ref={scroll} tabIndex={-1} className="chat-scroll chat-pane" onScroll={(event) => {
        const pane = event.currentTarget;
        pinned.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;
        setAwayFromLatest(!pinned.current);
      }}>
        <div className={empty ? "chat-content chat-welcome" : "chat-content"}>
          {isBriefing && <Briefing title={thread.title} routineId={thread.routineId} runs={runs.data} isError={runs.isError}
            retry={() => void runs.refetch()} onSelect={selectBriefing}
            linkedRun={linked.data} linkedError={linked.isError && !linked.data}
            linkedLoading={Boolean(linkedBriefingId) && linked.isPending}
            retryLinked={() => void linked.refetch()} />}
          {empty && (
            <section className="empty">
              <Banner artwork={blackAndGold.banner} />
              <div className="welcome-copy">
                <h2>{temporary ? "Temporary chat" : project ? `Chat in ${project.name}` : "Start a conversation"}</h2>
                {!temporary && <p>Your conversation is saved on the host.</p>}
                {!mode && recentBriefing && !draft.text.trim() && <button type="button" className="briefing-button" onClick={() => {
                  setDraft((current) => ({ ...current, text: "What changed since my briefing?", pending: undefined }));
                  composer.current?.focus();
                }}>What changed since my briefing?</button>}
              </div>
            </section>
          )}
          {threadId !== undefined && available?.conversationControls && !empty && <ConversationSearch threadId={threadId}
            onOpen={(page, id) => { pinned.current = false; setContext({ page, id }); }} />}
          {sourceEntryId !== undefined && !source.data && <p role={source.isError ? "alert" : "status"}>
            {source.isError ? "Couldn’t open this source message." : "Loading source message…"}
            {source.isError && <button type="button" onClick={() => void source.refetch()}>Try again</button>}
          </p>}
          {(visibleContext || sourceEntryId !== undefined) && <button type="button" className="composer-action" onClick={returnToLatest}>Return to latest messages</button>}
          {artifacts.data && artifacts.data.artifacts.length > 0 && <details className="chat-artifacts">
            <summary>Editable outputs</summary>
            <ul>{artifacts.data.artifacts.map((artifact) => <li key={artifact.id}>
              <button type="button" onClick={() => setEditingArtifact(artifact)}>{artifact.title}</button>
            </li>)}</ul>
          </details>}
          {!visibleContext && history.load && <div className="earlier">
            <button type="button" onClick={history.load} disabled={history.loading}>
              {history.loading ? "Loading…" : "Load earlier messages"}
            </button>
            {history.error && <p role="alert">Couldn’t load earlier messages. Try again.</p>}
          </div>}
          <ol aria-label="Conversation" className="messages">
            {visibleTranscript?.messages.map((message) => {
              const status = controls?.items.find(({ entryId }) => entryId === message.id)?.status;
              const hasActions = threadId !== undefined && !message.watchAlert && (capabilities?.conversationControls || capabilities?.artifacts);
              return <Message key={message.id} message={message} threadId={threadId}
                control={status === "applied" || status === "sent" ? status : undefined}
                remember={thread?.kind || temporary || message.watchAlert ? undefined : setRemembering}
                actions={hasActions ? <MessageActions message={message} busy={busy || revision.isPending || saveArtifact.isPending}
                  context={capabilities?.privateContext && message.role === "assistant" && !message.skillOffer && !message.skillDraft && !message.routineDraft && !message.watchDraft
                    ? <RetrievedContext threadId={threadId} entryId={message.id} /> : undefined}
                  quote={() => {
                    const quoted = message.text.split("\n").map((line) => `> ${line}`).join("\n");
                    setDraft((current) => ({ ...current, text: [current.text, quoted, ""].filter((line, index) => line || index > 0).join("\n").slice(0, maxMessageLength), pending: undefined }));
                    composer.current?.focus();
                  }}
                  revise={capabilities?.conversationControls ? (action, text) => revise(message, action, text) : undefined}
                  saveOutput={capabilities?.artifacts ? (kind) => saveArtifact.mutate({ message, kind }) : undefined} /> : undefined} />;
            })}
            {!visibleContext && echo && <Message message={{ id: -1, role: "user", text: echo.text, image: echo.image, parts: echo.parts && { ...echo.parts, items: echo.parts.items.map((part) => ({ ...part, file: files.find(({ id }) => id === part.id) })) }, incomplete: false }} />}
            {!visibleContext && progress.partial && <Message message={{ id: -2, role: "assistant", text: progress.partial, incomplete: false }} />}
          </ol>
          {!visibleContext && continueId !== undefined && capabilities?.conversationControls && !busy && <button type="button"
            className="composer-action" disabled={revision.isPending} onClick={() =>
              revision.mutate({ action: "continue", entryId: continueId, requestId: crypto.randomUUID() })}>Continue reply</button>}
          {skill.data && <SkillRunProgress run={skill.data} />}
        </div>
      </main>
      <footer className="composer-area">
        <div className="composer-inner">
          {showJump && <button type="button" className="jump-latest" onClick={() => {
            const pane = scroll.current;
            pinned.current = true;
            if (visibleContext) returnToLatest();
            if (pane) {
              pane.scrollTop = pane.scrollHeight;
              pane.focus({ preventScroll: true });
            }
            setAwayFromLatest(false);
          }}><ArrowDown /> Jump to latest</button>}
          {threadId !== undefined && controls && <ConversationQueue controls={controls} threadId={threadId} />}
          {showActivity && <ReplyActivity progress={progress} sending={submit.isPending} stopping={stopping} />}
          <form className="composer" onSubmit={send}
            onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
            onDrop={(event) => {
              if (capabilities?.files) return;
              const file = event.dataTransfer.files[0];
              if (!file) return;
              event.preventDefault();
              if (capabilities?.images && !submit.isPending && !attach.isPending) attach.mutate(file);
              else setNotice("Image upload unavailable.");
            }}>
            {(temporary || mode === "project" || threadId === undefined && available?.privateContext) && <div className="chat-private-mode">
              {threadId === undefined && available?.privateContext && <>
                <label htmlFor="chat-scope">Chat scope</label>
                <select id="chat-scope" value={temporary ? "temporary" : projectId ?? ""} disabled={submit.isPending}
                  onChange={(event) => {
                    const value = event.target.value;
                    void navigate({ to: "/chat/new", search: value === "temporary" ? { mode: "temporary" } : value ? { project: value } : {} });
                  }}>
                  <option value="">Personal chat</option>
                  <option value="temporary">Temporary chat</option>
                  {projectId && !project && <option value={projectId}>Project unavailable</option>}
                  {projects.data?.projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
                <Link to="/settings/profile" hash="projects-title">Manage projects</Link>
              </>}
              {temporary && <p id="chat-privacy-note" className="muted">Only your current message is sent to the model. Temporary chats stay in your transcript and backups and are excluded from future retrieval.</p>}
              {mode === "project" && <p id="chat-privacy-note" className="muted">
                {project ? `${project.name} uses its selected chats, memories and files.`
                  : projects.isPending ? "Loading project scope…" : "Project scope is unavailable."}
              </p>}
              {threadId === undefined && mode && !available?.privateContext && <p className="muted">
                {available ? "This server does not support this chat scope." : "Checking chat scope availability…"}
              </p>}
            </div>}
            {isBriefing && <div className="briefing-target muted">
              <CalendarDays aria-hidden="true" />
              <span id="briefing-target">{activeBriefing ? `Briefing · ${briefingLabel(activeBriefing)}`
                : activeBriefingId ? "Asking about a saved briefing"
                : linked.data?.status === "running" ? "Checking sources before follow-ups…"
                : linkedBriefingId ? "Select a completed briefing to ask about its results."
                : "Run a briefing to ask about its results."}</span>
              {latest && activeBriefingId !== latest.requestId &&
                <button type="button" disabled={submit.isPending} onClick={() => selectBriefing()}>Use latest briefing</button>}
            </div>}
            {capabilities?.files && !draft.image && <AttachmentPicker files={files} images={capabilities.images}
              disabled={submit.isPending || busy} onChange={setFiles} onBusy={setFilesBusy} input={fileInput} />}
            {preview && <div className="attached-image">
              <img src={preview} alt="Image preview" />
              <button type="button" className="composer-action" disabled={submit.isPending} onClick={() => {
                setDraft({ ...draft, image: undefined, pending: undefined });
                setNotice("");
              }}><X /> Remove image</button>
            </div>}
            <div className="composer-meta">
              <p role="status" data-tone={statusTone}>{status}</p>
              {showRetry && threadId !== undefined && <button type="button" className="composer-action retry-turn" disabled={blocked}
                onClick={() => {
                  setNotice("");
                  retry.mutate({ id: threadId, submissionId: retryId });
                }}>Retry</button>}
              {(draft.text || files.length > 0) && <button type="button" className="composer-action muted" disabled={submit.isPending || filesBusy}
                onClick={() => {
                  void Promise.allSettled(files.map(({ id }) => deleteAttachment(id)));
                  setDraft({ text: "" });
                  setNotice("");
                  composer.current?.focus();
                }}>
                <Trash2 /> Discard draft
              </button>}
            </div>
            <div className="composer-entry">
              {capabilities?.files && !draft.image && <button type="button" className="composer-action chat-tool" aria-label="Attach files"
                title="Attach files" disabled={submit.isPending || busy || filesBusy || files.length >= maxChatFiles}
                onClick={() => fileInput.current?.click()}><Paperclip /></button>}
              {capabilities?.images && !capabilities.files && <>
                <input hidden type="file" ref={fileInput} accept="image/png,image/jpeg" aria-label="Choose image"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) attach.mutate(file);
                    event.target.value = "";
                  }} />
                <button className="composer-action chat-tool" type="button" aria-label="Attach image"
                  title="Attach a PNG or JPEG up to 3 MB" disabled={submit.isPending || attach.isPending}
                  onClick={() => fileInput.current?.click()}><ImagePlus /></button>
              </>}
              <label htmlFor="message" className="sr-only">Message</label>
              <textarea
                id="message"
                ref={composer}
                rows={1}
                maxLength={maxMessageLength}
                aria-describedby={isBriefing ? "briefing-target" : mode ? "chat-privacy-note" : undefined}
                value={draft.text}
                placeholder={draft.image ? "Ask about this image…" : isBriefing ? "Ask about this briefing…" : isSkill ? "Ask a follow-up…" : "Message 66…"}
                onPaste={(event) => {
                  if (capabilities?.files) return;
                  const image = Array.from(event.clipboardData.files).find((file) => file.type.startsWith("image/"));
                  if (image && capabilities?.images && !submit.isPending && !attach.isPending) {
                    event.preventDefault();
                    attach.mutate(image);
                  }
                }}
                onChange={(event) => {
                  setDraft({ ...draft, text: event.target.value });
                  setNotice("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing
                    && event.nativeEvent.keyCode !== 229 && matchMedia("(pointer: fine)").matches) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              {capabilities?.reasoning && <button type="button" aria-label={draft.effort ? "Think harder · Deep" : "Think harder · Auto"} aria-pressed={draft.effort === "high"}
                title={draft.effort ? "Switch back to automatic reasoning" : "Reasoning adjusts automatically. Use high effort for this message."}
                className="composer-action chat-tool effort-toggle" disabled={submit.isPending}
                onClick={() => setDraft({ ...draft, effort: draft.effort ? undefined : "high", pending: undefined })}>
                <Brain /> {draft.effort ? "Deep" : "Auto"}
              </button>}
              {threadId !== undefined && active !== undefined ? (
                <>
                  {canControl && <>
                    <button type="button" className="composer-action" disabled={!canSendControl} onClick={() => submitControl("queue")}>Queue follow-up</button>
                    <button type="submit" className="composer-action send-correction" disabled={!canSendControl}>Send correction</button>
                  </>}
                  <button type="button" className="send" aria-label="Stop reply" title="Stop reply" disabled={stopping}
                    onClick={() => stop.mutate({ id: threadId, submissionId: active })}><Square fill="currentColor" /></button>
                </>
              ) : <button className="send" type="submit" aria-label="Send message"
                aria-busy={submit.isPending || retry.isPending || busy} disabled={blocked || !text}>
                <ArrowUp className="send-arrow" aria-hidden="true" />
                <Ellipsis className="send-progress" aria-hidden="true" />
              </button>}
            </div>
          </form>
        </div>
      </footer>
      {editingArtifact && threadId !== undefined && <ArtifactEditor key={editingArtifact.id} threadId={threadId}
        artifact={editingArtifact} onClose={() => setEditingArtifact(undefined)} />}
      {remembering && threadId !== undefined && <SaveMemory text={remembering.text} close={() => setRemembering(undefined)}
        source={available?.privateContext ? { conversationId: threadId, entryId: remembering.id } : undefined} projectId={projectId} />}
    </>
  );
}
