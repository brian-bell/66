import { defineDocFamily, defineEntry, defineExtension, defineTool, ToolResultEntry, type EntryRecord } from "@earendil-works/pi-durable";
import type { WatchAlert, WatchConfiguration } from "../shared/contracts/watch.ts";
import { normalizeWatchConfiguration, watchConfigurationSchema } from "./watch-config.ts";
import { routinePreviewUrls } from "./public-web-approval.ts";

export const WatchDraftEdit = defineDocFamily<{ configuration: WatchConfiguration | null; revision: number }, null>({
  kind: "66.watch-draft-edit", family: true, scope: "conversation", version: 1, history: "latest", fork: "initial",
  initial: () => ({ configuration: null, revision: 0 }), checkpointWhen: () => true,
});
export const WatchDeliveryReceipt = defineDocFamily<{ delivered: boolean }, null>({
  kind: "66.watch-delivery", family: true, scope: "conversation", version: 1, history: "latest", fork: "initial",
  initial: () => ({ delivered: false }), checkpointWhen: () => true,
});
export const WatchAlertEntry = defineEntry<WatchAlert>("66.watch-alert");

const toolName = "draft_watch";
const { destination: _destination, ...properties } = watchConfigurationSchema.properties;

export function watchDraftResult(entry: EntryRecord) {
  if (!ToolResultEntry.is(entry)) return;
  const result = entry.model?.find((message) => message.role === "toolResult" && message.toolName === toolName);
  if (result?.role !== "toolResult" || result.isError) return;
  return normalizeWatchConfiguration(result.details);
}

export function watchDrafting(defaultTimeZone?: () => string) {
  return defineExtension({
    name: "66.watch-drafting",
    tools: [defineTool({
      name: toolName,
      description: [
        "Show an editable watch draft when the owner asks to follow up only if something changes. Never enable a watch yourself.",
        "Use version when the owner asks only for the version on a public release page to change, change for other public page changes, and checks-fail for failed checks on a GitHub pull request.",
        "Use the exact public URL from the owner or search results. For GitHub use the owner, repo, and pull request number. Ask for the source if uncertain.",
        "Ask for the days and local time if missing. Use ISO weekdays and 24-hour HH:MM. Omit the time zone to use the owner's setting, and omit expiry only if the owner gave no deadline (the preview defaults to one week).",
        "If the owner asks to watch until an event, resolve its exact time with Calendar or ask. Never guess when the event occurs. Delivery is in this chat.",
      ].join(" "),
      parameters: { type: "object", additionalProperties: false, required: ["name", "source", "trigger", "schedule"], properties },
      callers: ["model"], replay: "safe",
      async execute(input, api, context) {
        const config = normalizeWatchConfiguration({
          timeZone: defaultTimeZone?.() ?? "UTC",
          expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          ...(input as Partial<WatchConfiguration>),
          destination: { kind: "conversation", conversationId: api.conversationId },
        });
        if (!config) return { output: [{ type: "text", text: "Specify a supported watch source, trigger, and schedule." }], isError: true };
        if (config.source.kind === "web") {
          const { items } = await api.commit((tx) => tx.scanEntries({ conversationId: api.conversationId, order: "descending" }, 32, undefined), context);
          if (!routinePreviewUrls(items).has(config.source.url)) {
            return { output: [{ type: "text", text: "Ask for the exact public page URL." }], isError: true };
          }
        }
        return { output: [{ type: "text", text: "An editable watch draft is ready for review." }], details: config, control: { terminate: true } };
      },
    })],
  });
}
