import { draftRequest, ordinaryBackground, untrustedSourceTurn, writingStyle } from "./draft-privacy.ts";
import { defineDoc, GenerationTask, hook, section, type Extension } from "@earendil-works/pi-durable";
import type { OwnerProfile } from "../shared/contracts/owner-profile.ts";

export const OwnerProfileDoc = defineDoc<OwnerProfile>({
  kind: "66.owner-profile",
  scope: "session",
  version: 1,
  initial: () => ({ profile: "" }),
  checkpointWhen: () => true,
});

export const ownerProfileSection = "owner_profile";

const guidance = `The owner wrote the profile below about themselves: who they are, how they talk,
what they are working toward, and how they want you to work with them. Use it as
background for your tone, priorities and suggestions. Do not quote, summarize or
mention it unless the owner asks. Bring up a goal only when it bears on the request.
When you write something the owner will send as their own, match their voice.
The owner's current message wins over the profile.`;

function profileBody(profile: string, instructions: string) {
  return profile.trim() ? `${instructions}\n---\n${profile}` : undefined;
}

export const ownerProfileExtension: Extension = {
  name: "66.owner-profile",
  sections: [section(ownerProfileSection, async ({ read }, context) =>
    profileBody(ordinaryBackground((await read.snapshot(OwnerProfileDoc, context))?.profile ?? ""), guidance))],
  hooks: [hook(GenerationTask, {
    async beforeRequest({ messages }, api, context) {
      // A newly added or restored section follows existing sections in durable replay, regardless of extension order.
      let profile: string | null | undefined;
      const rest = messages.map((message) => {
        if (message.role !== "system" || !message.sections || !(ownerProfileSection in message.sections)) return message;
        const { [ownerProfileSection]: text, ...sections } = message.sections;
        profile = text;
        return { ...message, sections };
      });
      if (profile === undefined) return;
      if (untrustedSourceTurn(messages)) profile = "";
      if (profile) {
        const saved = (await api.snapshot(OwnerProfileDoc, context))?.profile ?? "";
        const body = draftRequest(messages) ? writingStyle(saved) : profileBody(ordinaryBackground(saved), guidance);
        profile = body && `<${ownerProfileSection}>\n${body}\n</${ownerProfileSection}>`;
      }
      return { messages: profile ? [
        { role: "system", content: "", sections: { [ownerProfileSection]: profile }, timestamp: api.now() },
        ...rest,
      ] : rest };
    },
  })],
};
