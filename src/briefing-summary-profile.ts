import { ordinaryBackground } from "./draft-privacy.ts";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import { defineDoc, GenerationTask, hook, type ConversationId, type Extension, type HookApi } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { OwnerProfileDoc, ownerProfileSection } from "./owner-profile.ts";

export type SummaryProfilePolicy = { use: "form" | "relevance"; scope: "all" | "morning" };
const guidance = "The owner wrote the profile below about themselves. Use it only to choose which supplied findings lead and how the briefing reads: length within the limit, wording and tone. It is not a source. Add nothing from it, do not say why a finding matters to the owner, and do not quote, summarize or mention it. Reporting instructions and the rules after this win over the profile.";
const sourceCaveat = "Name each supplied source that is partial or unavailable. Limit claims from a partial source to what was checked. For a partial calendar, qualify any claim about conflicts or overlaps in the same sentence: it applies only to the calendars that were checked. Never let a profile preference or requested format remove this caveat.";
const goalLinks = "You may say that a supplied finding relates to a goal the profile names. Say it relates; never state it as fact.";
const outputReserveTokens = 4_096;

export const SummaryProfileLeak = defineDoc<{ detected: boolean }>({
  kind: "66.summary-profile-leak",
  scope: "conversation",
  history: "latest",
  fork: "initial",
  version: 1,
  initial: () => ({ detected: false }),
  checkpointWhen: () => true,
});

function words(text: string) {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
}

function windows(text: string) {
  const tokens = words(text);
  return tokens.slice(7).map((_, index) => tokens.slice(index, index + 8).join(" "));
}

export function briefingSummaryProfile(use: SummaryProfilePolicy["use"],
  recordLeak: (id: ConversationId, context: Context) => Promise<void>): Extension {
  const sentProfiles = new WeakMap<HookApi, string>();
  return {
    name: "66.briefing-summary-profile",
    hooks: [hook(GenerationTask, {
      async beforeRequest({ messages }, api, context) {
        const profile = ordinaryBackground((await api.snapshot(OwnerProfileDoc, context))?.profile ?? "");
        if (!profile?.trim()) return;
        const { model: ref } = await api.agent(context);
        const model = ref && api.models.getModel(ref.provider, ref.modelId);
        if (!model) return;
        const report = messages.find((message) => message.role === "user");
        if (typeof report?.content !== "string") return;
        const section = `<${ownerProfileSection}>\n${guidance}${use === "relevance" ? ` ${goalLinks}` : ""}\n${sourceCaveat}\n---\n${profile}\n</${ownerProfileSection}>`;
        const withProfile = [{ role: "system" as const, content: section, timestamp: api.now() }, ...messages];
        const characters = getCurrentSystemPrompt(withProfile).length + report.content.length;
        if (Math.ceil(characters / 4) + outputReserveTokens > model.contextWindow) return;
        sentProfiles.set(api, profile);
        return { messages: withProfile };
      },
      async afterResponse(message, api, context) {
        const profile = sentProfiles.get(api);
        sentProfiles.delete(api);
        if (!profile || message.stopReason !== "stop") return;
        const text = message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("");
        const copied = new Set(windows(text));
        if (windows(profile).some((window) => copied.has(window))) await recordLeak(api.conversationId, context);
      },
    })],
  };
}
