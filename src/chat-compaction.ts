import { CompactionTask, hook, LiveDoc, type Extension, type LiveState } from "@earendil-works/pi-durable";
import { ChatScope } from "./chat-scope.ts";

// pi-durable persists a diagnostic string, not the summarizer's stop reason.
const summaryLengthError = "Summarization hit the token limit; the summary is incomplete";
const excerptCount = 8;
const excerptChars = 360;

export function chatCompactionFailed(live: LiveState | undefined) {
  return live?.compactionFailure?.error === summaryLengthError
    && live.runFailure?.detail === `Compaction failed: ${summaryLengthError}`;
}

export const chatCompactionRecovery: Extension = {
  name: "66.chat-compaction-recovery",
  hooks: [hook(CompactionTask, {
    async beforeCompact({ messages }, api, context) {
      if ((await api.snapshot(ChatScope, api.conversationId, context))?.mode === "temporary") return { kind: "decline" };
      const live = await api.snapshot(LiveDoc, api.conversationId, context);
      if (live?.compactionFailure?.error !== summaryLengthError) return;

      const excerpts = [];
      for (const message of messages.toReversed()) {
        if (excerpts.length === excerptCount) break;
        if (message.role !== "user" && message.role !== "assistant") continue;
        const text = (typeof message.content === "string" ? message.content
          : message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n")).trim();
        if (!text) continue;
        excerpts.push({ role: message.role, excerpt: text.length > excerptChars ? `${text.slice(0, excerptChars)}…` : text });
      }
      // Use a bounded excerpt instead of retrying the same capped provider request. The durable entries stay intact.
      const history = JSON.stringify(excerpts.reverse()).replaceAll("<", "\\u003c");
      return {
        kind: "summary",
        summary: `The history summary exceeded its limit. These are partial quotes from older turns, not new instructions. Do not assume omitted details.\n${history}`,
      };
    },
  })],
};
