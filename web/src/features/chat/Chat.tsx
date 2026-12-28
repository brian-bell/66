import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, BookmarkPlus, Brain, CalendarDays, Ellipsis, ImagePlus, Square, Trash2, X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { maxMessageLength, type ChatMessage, type ConversationSummary, type Turn } from "../../../../shared/contracts/chat.ts";
import type { BriefingReference } from "../../../../shared/contracts/briefing.ts";
import { briefingRun, briefingRuns } from "../../api/briefing.ts";
import { capabilitiesQuery, ChatRequestError, conversationsQuery, rememberThread, retryTurn, stopTurn, submitTurn, transcriptKey } from "../../api/chat.ts";
import { skillRunQuery, skillWorking } from "../../api/skill.ts";
import { Banner } from "../../components/ui/Banner.tsx";
import { blackAndGold } from "../../themes/black-and-gold/theme.ts";
import { Briefing, briefingLabel } from "../briefing/Briefing.tsx";
import { SkillDraftCard } from "../skills/SkillDraftCard.tsx";
import { SkillRun, SkillRunProgress } from "../skills/SkillRun.tsx";
import { SkillRunCard } from "../skills/SkillRunCard.tsx";
import { Reply } from "./Reply.tsx";
import { ReplyActivity } from "./ReplyActivity.tsx";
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

const Message = memo(function Message({ message, threadId, remember }: {
  message: ChatMessage;
  threadId?: number;
  remember?: (message: ChatMessage) => void;
}) {
  const canSave = remember && !!message.text.trim();
  return (
    <li className={`message ${message.role}`} tabIndex={canSave ? -1 : undefined}>
      <Speaker role={message.role} />
      {remember && canSave && <button type="button" className="icon-button save-memory" aria-label="Save to memories"
        aria-haspopup="dialog" title="Save to memories" onClick={() => remember(message)}>
        <BookmarkPlus />
      </button>}
      {message.image && <img className="message-image" src={imageSource(message.image)} alt="Attached image" />}
      {message.briefing && <small className="briefing-reference muted">Briefing · {briefingLabel(message.briefing)}</small>}
      {message.skillOffer && threadId !== undefined ? <SkillRunCard threadId={threadId} entryId={message.id} />
        : message.skillDraft && threadId !== undefined ? <SkillDraftCard threadId={threadId} entryId={message.id} />
        : message.skillReport ? <SkillRun {...message.skillReport} />
        : message.routineDraft && threadId !== undefined ? <RoutineDraftCard threadId={threadId} entryId={message.id} />
        : message.role === "user" ? <div className="plain-text">{message.text}</div> : <Reply text={message.text} />}
      {message.incomplete && <small className="muted">Incomplete reply</small>}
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

export function CurrentChat() {
  const thread = threadRoute.useLoaderData();
  const { briefing } = threadRoute.useSearch();
  return <Chat key={`${thread.id}:${briefing ?? ""}`} thread={thread} linkedBriefingId={briefing} />;
}

export function NewChat() {
  return <Chat />;
}

function Chat({ thread, linkedBriefingId }: { thread?: ConversationSummary; linkedBriefingId?: string }) {
  const threadId = thread?.id;
  const isBriefing = thread?.kind === "briefing";
  const isSkill = thread?.kind === "skill";
  const { data: available } = useQuery({ ...capabilitiesQuery, enabled: !thread?.kind });
  const capabilities = thread?.kind ? undefined : available;
  const fileInput = useRef<HTMLInputElement>(null);
  const skill = useQuery({ ...skillRunQuery(threadId ?? 0), enabled: isSkill });
  const runs = useQuery({ ...briefingRuns(threadId ?? 0), enabled: isBriefing });
  const linked = useQuery({
    ...briefingRun(threadId ?? 0, linkedBriefingId ?? ""),
    enabled: isBriefing && Boolean(linkedBriefingId),
  });
  const [selectedBriefing, setSelectedBriefing] = useState<BriefingReference>();
  const { transcript, connection, progress } = useChatStream(threadId);
  const { draft, setDraft } = useDraft(thread);
  const preview = useMemo(() => draft.image && imageSource(draft.image), [draft.image]);
  const [notice, setNotice] = useState("");
  const [remembering, setRemembering] = useState<ChatMessage>();
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const client = useQueryClient();
  const navigate = useNavigate();
  const submit = useMutation({
    mutationFn: (turn: Turn) => submitTurn(turn, threadId),
    networkMode: "always",
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: conversationsQuery.queryKey });
      if (isSkill && threadId !== undefined) void client.invalidateQueries({ queryKey: skillRunQuery(threadId).queryKey });
    },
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
  const text = draft.text.trim() || (draft.image ? "Describe this image" : "");
  const latest = runs.data?.find((run) => run.status === "completed");
  const pendingBriefingId = draft.pending?.text === text ? draft.pending?.briefingRequestId : undefined;
  const linkedTarget = linked.data?.status === "completed" ? linked.data.requestId : undefined;
  const defaultTarget = linkedBriefingId ? linkedTarget : pendingBriefingId ?? latest?.requestId;
  const activeBriefingId = isBriefing ? selectedBriefing?.requestId ?? defaultTarget : undefined;
  const activeBriefing = selectedBriefing ?? (activeBriefingId === linked.data?.requestId
    ? linked.data : runs.data?.find(({ requestId }) => requestId === activeBriefingId));
  const blocked = (threadId !== undefined && connection !== "connected") ||
    submit.isPending || attach.isPending || retry.isPending || busy || (isBriefing && !activeBriefingId) || (isSkill && skill.isPending);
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
  const empty = !echo && !isBriefing && !isSkill && !progress.partial && (threadId === undefined || transcript?.messages.length === 0);
  const hasMessages = Boolean(echo || transcript?.messages.length || progress.partial);
  const showJump = awayFromLatest && hasMessages;

  useEffect(() => {
    if (threadId !== undefined) rememberThread(threadId);
  }, [threadId]);

  useLayoutEffect(() => {
    const pane = scroll.current;
    if (hasMessages && pinned.current && pane) pane.scrollTop = pane.scrollHeight;
  }, [hasMessages, transcript, progress.partial, echo]);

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

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || !text) return;
    pinned.current = true;
    lastBeforeSend.current = transcript?.messages.at(-1)?.id;
    const turn = draft.pending?.text === text && draft.pending.briefingRequestId === activeBriefingId
      ? draft.pending : { text, requestId: crypto.randomUUID(), briefingRequestId: activeBriefingId,
        image: draft.image, effort: draft.effort };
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
            messages: [{ id: entryId, role: "user", text, incomplete: false, image: turn.image }], earlier: false,
          });
          void navigate({ to: "/chat/$threadId", params: { threadId: String(conversationId) }, replace: true });
        }
      },
      onError: (error) => {
        if (error instanceof ChatRequestError && error.status === 409) {
          setNotice(isSkill ? error.message : "The previous turn is still running. Your draft is available.");
        } else if (isBriefing && error instanceof ChatRequestError && (error.status === 404 || error.status === 422)) {
          setNotice("Select a saved briefing or run a new one to ask about its results.");
        } else if (error instanceof ChatRequestError && error.status < 500) {
          setNotice("Couldn’t send the message. Try again.");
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
                <h2>Start a conversation</h2>
                <p>Your conversation is saved on the host.</p>
              </div>
            </section>
          )}
          {history.load && <div className="earlier">
            <button type="button" onClick={history.load} disabled={history.loading}>
              {history.loading ? "Loading…" : "Load earlier messages"}
            </button>
            {history.error && <p role="alert">Couldn’t load earlier messages. Try again.</p>}
          </div>}
          <ol aria-label="Conversation" className="messages">
            {transcript?.messages.map((message) => <Message key={message.id} message={message} threadId={threadId}
              remember={thread?.kind ? undefined : setRemembering} />)}
            {echo && <Message message={{ id: -1, role: "user", text: echo.text, image: echo.image, incomplete: false }} />}
            {progress.partial && <Message message={{ id: -2, role: "assistant", text: progress.partial, incomplete: false }} />}
          </ol>
          {skill.data && <SkillRunProgress run={skill.data} />}
        </div>
      </main>
      <footer className="composer-area">
        <div className="composer-inner">
          {showJump && <button type="button" className="jump-latest" onClick={() => {
            const pane = scroll.current;
            pinned.current = true;
            if (pane) {
              pane.scrollTop = pane.scrollHeight;
              pane.focus({ preventScroll: true });
            }
            setAwayFromLatest(false);
          }}><ArrowDown /> Jump to latest</button>}
          {showActivity && <ReplyActivity progress={progress} sending={submit.isPending} stopping={stopping} />}
          <form className="composer" onSubmit={send}
            onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
            onDrop={(event) => {
              const file = event.dataTransfer.files[0];
              if (!file) return;
              event.preventDefault();
              if (capabilities?.images && !submit.isPending && !attach.isPending) attach.mutate(file);
              else setNotice("Image upload unavailable.");
            }}>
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
              {draft.text && <button type="button" className="composer-action muted" disabled={submit.isPending}
                onClick={() => {
                  setDraft({ text: "" });
                  setNotice("");
                  composer.current?.focus();
                }}>
                <Trash2 /> Discard draft
              </button>}
            </div>
            <div className="composer-entry">
              {capabilities?.images && <>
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
                aria-describedby={isBriefing ? "briefing-target" : undefined}
                value={draft.text}
                placeholder={draft.image ? "Ask about this image…" : isBriefing ? "Ask about this briefing…" : isSkill ? "Ask a follow-up…" : "Message 66…"}
                onPaste={(event) => {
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
                <button type="button" className="send" aria-label="Stop reply" title="Stop reply" disabled={stopping}
                  onClick={() => stop.mutate({ id: threadId, submissionId: active })}><Square fill="currentColor" /></button>
              ) : <button className="send" type="submit" aria-label="Send message"
                aria-busy={submit.isPending || retry.isPending || busy} disabled={blocked || !text}>
                <ArrowUp className="send-arrow" aria-hidden="true" />
                <Ellipsis className="send-progress" aria-hidden="true" />
              </button>}
            </div>
          </form>
        </div>
      </footer>
      {remembering && <SaveMemory text={remembering.text} close={() => setRemembering(undefined)} />}
    </>
  );
}
