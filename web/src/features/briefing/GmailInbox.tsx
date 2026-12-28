import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Mail } from "lucide-react";
import { useId, useState } from "react";
import type { GmailCandidate, GmailResult } from "../../../../shared/contracts/briefing.ts";
import { suggestGmailReply } from "../../api/briefing.ts";
import { ChatRequestError } from "../../api/chat.ts";
import { BriefingSource } from "./BriefingSource.tsx";

function ReplySuggestion({ requestId, candidate }: { requestId: string; candidate: GmailCandidate }) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const suggest = useMutation({
    mutationFn: () => suggestGmailReply(requestId, candidate.id),
    networkMode: "always",
    onSuccess: ({ text }) => setDraft(text),
  });

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <details className="gmail-suggestion">
      <summary>Reply suggestion</summary>
      <p className="muted">Your AI model gets the subject, an email excerpt and general writing preferences. Your full profile and saved memories stay out of this request. Review the reply before sharing.</p>
      {suggest.isSuccess ? (
        <div className="connection-form">
          <label htmlFor={id}>Suggested reply</label>
          <textarea id={id} rows={4} value={draft} onChange={(event) => {
            setDraft(event.target.value);
            setCopied(false);
          }} />
          <button type="button" className="briefing-button" onClick={() => void copy()} disabled={!draft.trim()}>Copy reply</button>
          {copied && <p role="status">Reply copied.</p>}
          {copyFailed && <p role="alert">Select and copy the reply text.</p>}
        </div>
      ) : (
        <button className="briefing-button" type="button" onClick={() => suggest.mutate()} disabled={suggest.isPending}>
          {suggest.isPending ? "Writing suggestion…" : "Generate reply suggestion"}
        </button>
      )}
      {suggest.isError && <p role="alert">{suggest.error instanceof ChatRequestError && suggest.error.status === 409
        ? "Connect Gmail and run a fresh briefing to suggest a reply." : "Couldn’t generate a reply suggestion. Try again."}</p>}
    </details>
  );
}

export function GmailInbox({ requestId, result, timeZone }: { requestId: string; result: GmailResult; timeZone: string }) {
  const date = new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: "medium", timeStyle: "short" });
  const count = result.candidates.length;
  const matches = count === 1 ? "1 candidate" : `${count} candidates`;
  const status = result.reason === "connect" || result.reason === "unconfigured" ? "Connect Gmail"
    : result.status === "unavailable" ? "Unavailable"
    : result.status === "partial" ? "Partial results"
    : count ? matches : "No matching conversations";

  return (
    <BriefingSource icon={Mail} name="Gmail" status={status}>
      {(result.reason === "connect" || result.reason === "unconfigured") &&
        <p><Link to="/settings/connections">Open Connections</Link> to grant read-only Gmail access.</p>}
      {result.reason === "api_disabled" && <p>Enable the Gmail API in the Google Cloud project used by 66.</p>}
      {result.reason === "unavailable" && <p>66 couldn’t check Gmail. Run the briefing again to retry.</p>}
      {result.status !== "unavailable" && <p className="muted">Matched your Gmail search <code>{result.query}</code></p>}
      {count > 0 && (
        <ul className="briefing-items">
          {result.candidates.map((candidate) => (
            <li key={candidate.id}>
              <a href={candidate.url} target="_blank" rel="noreferrer">{candidate.subject}</a>
              <p className="muted">{candidate.from}{candidate.receivedAt && ` · ${date.format(new Date(candidate.receivedAt))}`}</p>
              <ReplySuggestion requestId={requestId} candidate={candidate} />
            </li>
          ))}
        </ul>
      )}
    </BriefingSource>
  );
}
