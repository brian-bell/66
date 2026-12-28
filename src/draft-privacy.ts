import { createAssistantMessageEventStream, type AssistantMessageEventStream, type Message, type Model } from "@earendil-works/pi-ai";

const writing = /\b(?:draft|(?:reply|respond)(?! (?:with|in|using|only|just|briefly)\b)|replies|send|forward|rewrite|compose|sign off|tweet|post|publish|email (?:him|her|them|the)|message (?:him|her|them|the)|text (?!of\b)|write (?:me |a |an |to |back |my |our |the ))\b/i;
const revision = /\b(?:shorter|longer|warmer|friendlier|less|more|again|revise|change|instead|edit|add|remove|make it|include|translate|polish)\b/i;
const sensitive = /\b(?:confidential|secret|password|passphrase|passcode|pin|api[ -]?key|access token|private (?:key|code)|recovery code|do not share|never share)\b/i;

export function draftRequest(messages: readonly Message[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== "user") continue;
    const text = typeof message.content === "string" ? message.content :
      message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join(" ");
    if (writing.test(text) || /^(?:(?:please|can you|could you)\s+)?(?:email|message|dm|ping)\s+/i.test(text.trim())) return true;
    if (!revision.test(text)) return false;
  }
  return false;
}

export function untrustedSourceTurn(messages: readonly Message[]) {
  const latest = messages.findLastIndex((message) => message.role === "user");
  return latest >= 0 && messages.slice(latest + 1).some((message) => message.role === "toolResult" &&
    (message.toolName === "read_personal_source" || message.toolName === "lookup_web"));
}

function sentences(text: string) {
  return text.split(/(?<=[.!?])(?=\s)|\n/);
}

export function ordinaryBackground(text: string) {
  if (!sensitive.test(text)) return text;
  return sentences(text).filter((line) => !sensitive.test(line)).join("\n").trim();
}

export function writingStyle(profile: string) {
  const text = ordinaryBackground(profile).toLowerCase();
  const style = ["brief", "short", "concise", "direct", "friendly", "warm", "casual", "formal", "professional", "plain language"]
    .filter((word) => new RegExp("\\b" + word + "\\b").test(text));
  return style.length ? "Preferred writing style: " + style.join(", ") + "." : "";
}

function normalized(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export function draftGuard(saved: string[]) {
  const fragments = new Set<string>();
  for (const sentence of saved.flatMap(sentences)) {
    const exact = normalized(sentence);
    if (exact.length >= 16) fragments.add(exact);
    const label = sensitive.exec(sentence);
    if (!label) continue;
    const value = sentence.slice(label.index + label[0].length)
      .replace(/^(?:code\b|token\b|key\b|is\b|was\b|[:=\s-])*/i, "");
    const token = normalized(value.split(/\s/)[0] ?? "");
    if (token.length >= 4) fragments.add(token);
    for (const word of sentence.split(/\s+/)) {
      if (/\d/.test(word) && normalized(word).length >= 4) fragments.add(normalized(word));
    }
  }
  if (!fragments.size) return;
  return (text: string) => {
    const candidate = normalized(text);
    for (const fragment of fragments) if (candidate.includes(fragment)) return true;
    return false;
  };
}

const guards = new WeakMap<Message, NonNullable<ReturnType<typeof draftGuard>>>();

export function protectDraft(messages: readonly Message[], saved: string[]) {
  const guard = draftGuard(saved);
  const owner = messages.findLast((message) => message.role === "user");
  if (guard && owner) guards.set(owner, guard);
}

// A secret can span multiple deltas. Hold only guarded drafts until the entire response is checked.
export function checkDraftStream(messages: readonly Message[], upstream: AssistantMessageEventStream, model: Model<string>) {
  const owner = messages.findLast((message) => message.role === "user");
  const guard = owner && guards.get(owner);
  if (!guard) return upstream;
  const safe = createAssistantMessageEventStream();
  void upstream.result().then((message) => {
    const text = message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
    if (message.stopReason === "pending") throw new Error("Incomplete draft");
    if (guard(text) || guard(JSON.stringify(message.content))) {
      safe.push({ type: "done", reason: "stop", message: { ...message, stopReason: "stop",
        content: [{ type: "text", text: "I withheld this draft because it matched private saved information. Try rephrasing without personal details." }] } });
    } else if (message.stopReason === "error" || message.stopReason === "aborted") {
      safe.push({ type: "error", reason: message.stopReason, error: { ...message, content: [] } });
    } else {
      safe.push({ type: "done", reason: message.stopReason, message });
    }
  }).catch(() => {
    safe.push({ type: "error", reason: "error", error: {
      role: "assistant", content: [], stopReason: "error", errorMessage: "Unable to verify draft privacy",
      api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
      usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    } });
  }).finally(() => safe.end());
  return safe;
}
