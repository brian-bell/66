import { AsyncLocalStorage } from "node:async_hooks";
import type { Context } from "@earendil-works/pi-ai";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai/utils/transcript";
import type { UsagePurpose } from "../shared/contracts/model-usage.ts";
import { GenerationTask, hook, type Extension } from "@earendil-works/pi-durable";

const direct = new AsyncLocalStorage<UsagePurpose>();
const taggedPayloads = new WeakMap<object, UsagePurpose>();

export const withUsagePurpose = <T>(purpose: UsagePurpose, request: () => T): T => direct.run(purpose, request);
export function tagUsagePayload(payload: unknown, purpose: UsagePurpose) {
  if (payload !== null && typeof payload === "object") taggedPayloads.set(payload, purpose);
}
export function payloadPurpose(payload: unknown) {
  return payload !== null && typeof payload === "object" ? taggedPayloads.get(payload) : undefined;
}

export const briefingSummaryUsage: Extension = {
  name: "66.briefing-summary-usage",
  hooks: [hook(GenerationTask, {
    beforeProviderRequest({ payload }) { tagUsagePayload(payload, "briefing-summary"); },
  })],
};

export function modelPurpose(context: Context, hasGenerationHook: boolean): UsagePurpose {
  const explicit = direct.getStore();
  if (explicit) return explicit;
  // pi-durable compaction bypasses the generation hook and supplies its own system message.
  if (!hasGenerationHook) {
    const system = getCurrentSystemMessage(context.messages);
    if (typeof system?.content === "string" &&
        system.content.startsWith("You are a context summarization assistant. Your task is to read a conversation")) return "compaction";
  }
  const lastUser = context.messages.findLastIndex(({ role }) => role === "user");
  const drafting = context.messages.slice(lastUser + 1).some((message) => message.role === "assistant" &&
    message.content.some((block) => block.type === "toolCall" &&
      (block.name === "draft_briefing_routine" || block.name === "search_routine_web")));
  return drafting ? "routine-draft" : "chat";
}
