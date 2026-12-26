import { useMutation } from "@tanstack/react-query";
import { ArrowUp, Ellipsis, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { maxMessageLength, type ChatMessage } from "../../../../shared/contracts/chat.ts";
import { ChatRequestError, exportUrl, submitTurn } from "../../api/chat.ts";
import { Banner } from "../../components/ui/Banner.tsx";
import { blackAndGold } from "../../themes/black-and-gold/theme.ts";
import { useChatStream } from "./useChatStream.ts";
import { useDraft } from "./useDraft.ts";

function Message({ message }: { message: ChatMessage }) {
  return (
    <li className={`message ${message.role}`}>
      <span className="speaker">{message.role === "user" ? "You" : "66"}</span>
      {message.role === "user" ? <div className="plain-text">{message.text}</div> : (
        <div className="markdown">
          <Markdown
            remarkPlugins={[remarkGfm]}
            skipHtml
            disallowedElements={["img"]}
            urlTransform={(url) => /^(https?:\/\/|mailto:)/i.test(url) ? url : ""}
          >
            {message.text}
          </Markdown>
        </div>
      )}
      {message.incomplete && <small className="muted">Incomplete reply</small>}
    </li>
  );
}

const progressLabels = {
  idle: "",
  running: "66 is replying…",
  interrupted: "The reply was interrupted by a restart. Send a message to continue.",
  failed: "66 couldn’t finish the reply. Send a message to try again.",
};

export function Chat() {
  const { transcript, connection, progress } = useChatStream();
  const { draft, setDraft } = useDraft();
  const [notice, setNotice] = useState("");
  const submit = useMutation({ mutationFn: submitTurn, networkMode: "always" });
  const scroll = useRef<HTMLElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const pinned = useRef(true);

  const entryId = submit.data?.entryId;
  const acknowledged = entryId !== undefined && !transcript?.messages.some((message) => message.id >= entryId);
  const busy = acknowledged || progress.status === "running";
  const blocked = connection !== "connected" || submit.isPending || busy;
  const text = draft.text.trim();
  const status = connection === "connecting" ? "Connecting to chat…"
    : connection === "reconnecting" ? "Connection lost. Reconnecting…"
    : submit.isPending ? "Sending…"
    : notice || (acknowledged ? "Message accepted…" : progressLabels[progress.status]);

  useLayoutEffect(() => {
    const pane = scroll.current;
    if (pinned.current && pane) pane.scrollTop = pane.scrollHeight;
  }, [transcript, progress.partial]);

  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!pane) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) pane.scrollTop = pane.scrollHeight;
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || !text) return;
    const turn = draft.pending?.text === text ? draft.pending : { text, requestId: crypto.randomUUID() };
    setDraft({ ...draft, pending: turn });
    setNotice("");
    submit.mutate(turn, {
      onSuccess: () => setDraft((current) => current.text.trim() === turn.text ? { text: "" } : { text: current.text }),
      onError: (error) => {
        if (error instanceof ChatRequestError && error.status === 409) {
          setNotice("The previous turn is still running. Your draft is available.");
        } else if (error instanceof ChatRequestError && error.status < 500) {
          setNotice("Couldn’t send the message. Try again.");
        } else {
          setNotice("Delivery is uncertain. Send the same message again to check delivery.");
        }
      },
    });
  }

  return (
    <>
      <main id="main" ref={scroll} tabIndex={-1} className="chat-scroll" onScroll={(event) => {
        const pane = event.currentTarget;
        pinned.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;
      }}>
        <div className="chat-content">
          <Banner artwork={blackAndGold.banner} />
          {transcript?.messages.length === 0 && (
            <section className="empty">
              <h2>Start a conversation</h2>
              <p>Your conversation is saved on the host.</p>
            </section>
          )}
          {transcript?.earlier && <p className="earlier"><a href={exportUrl} download>Export chat</a> to read earlier messages.</p>}
          <ol aria-label="Conversation" className="messages">
            {transcript?.messages.map((message) => <Message key={message.id} message={message} />)}
            {progress.partial && (
              <li className="message assistant">
                <span className="speaker">66</span>
                <div className="plain-text">{progress.partial}</div>
              </li>
            )}
          </ol>
        </div>
      </main>
      <footer className="composer-area bg-background">
        <div className="composer-inner">
          <div className="composer-meta">
            <p role="status">{status}</p>
            {draft.text && <button type="button" className="clear-draft muted" disabled={submit.isPending}
              onClick={() => {
                setDraft({ text: "" });
                setNotice("");
                composer.current?.focus();
              }}>
              <Trash2 /> Discard draft
            </button>}
          </div>
          <form className="composer bg-surface" onSubmit={send}>
            <label htmlFor="message" className="sr-only">Message</label>
            <textarea
              id="message"
              ref={composer}
              rows={1}
              maxLength={maxMessageLength}
              value={draft.text}
              placeholder="Message 66…"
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
            <button className="send bg-accent" type="submit" aria-label="Send message"
              aria-busy={submit.isPending || busy} disabled={blocked || !text}>
              <ArrowUp className="send-arrow" aria-hidden="true" />
              <Ellipsis className="send-progress" aria-hidden="true" />
            </button>
          </form>
        </div>
      </footer>
    </>
  );
}
