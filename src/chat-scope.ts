import { defineDoc } from "@earendil-works/pi-durable";
import type { ConversationScope, ProjectList } from "../shared/contracts/chat.ts";

export const ChatScope = defineDoc<ConversationScope>({
  kind: "66.chat-scope", scope: "conversation", history: "latest", fork: "initial",
  version: 1, initial: () => ({}), checkpointWhen: () => true,
});

export const ChatProjects = defineDoc<ProjectList>({
  kind: "66.chat-projects", scope: "session",
  version: 1, initial: () => ({ projects: [] }), checkpointWhen: () => true,
});

export const InternalBriefing = defineDoc<{ hidden: boolean }>({
  kind: "66.internal-briefing", scope: "conversation", history: "latest", fork: "initial",
  version: 1, initial: () => ({ hidden: true }), checkpointWhen: () => true,
});

export const temporaryInstructions = "You are 66 in a temporary chat. Answer only from the current message and general knowledge. There are no tools or earlier messages available. If the request refers to missing context, ask the owner to provide it. Never invent missing details.";
