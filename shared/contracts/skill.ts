export const skillCaps = { searches: 8, pages: 12, turns: 20, milliseconds: 600_000 } as const;

export type SkillAbility = "web_search" | "read_page";
export type SkillLimits = { [Key in keyof typeof skillCaps]: number };
export type Skill = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  abilities: SkillAbility[];
  limits: SkillLimits;
  status: "on" | "off";
  revision: number;
};

export type SkillSource = { number: number; url: string; title: string; date?: string };
export type UnreadSkillPage = { url: string; reason: string };
export type SkillReport = {
  markdown: string;
  summary: string;
  sources: SkillSource[];
  unread: UnreadSkillPage[];
  partial: boolean;
};

export type SkillOffer = { name: string; question: string; unavailable?: string };
export type SkillRun = {
  conversationId: number;
  status: "running" | "stopping" | "stopped" | "completed" | "failed";
  progress: string;
  result?: { summary: string; partial: boolean };
};
export type SkillCard = { offer: SkillOffer; run?: SkillRun };
