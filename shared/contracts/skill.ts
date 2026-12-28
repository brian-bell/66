export const skillCaps = { searches: 8, pages: 12, failedReads: 6, turns: 20, milliseconds: 600_000 } as const;

export const skillAbilityCatalog = { web_search: "Search the public web", read_page: "Read public pages" } as const;
export type SkillAbility = keyof typeof skillAbilityCatalog;
export type SkillLimits = { [Key in Exclude<keyof typeof skillCaps, "failedReads">]: number } & { failedReads?: number };
export type SkillFields = {
  name: string;
  description: string;
  instructions: string;
  abilities: SkillAbility[];
  limits: SkillLimits;
};
export type Skill = SkillFields & { id: string; status: "on" | "off"; revision: number };

export const skillFieldLengths = { name: 80, description: 400, instructions: 4_000 } as const;
export const skillLimitFields = {
  searches: { label: "Searches", unit: 1 },
  pages: { label: "Usable pages", unit: 1 },
  failedReads: { label: "Failed reads", unit: 1 },
  turns: { label: "Model turns", unit: 1 },
  milliseconds: { label: "Time (minutes)", unit: 60_000 },
} as const satisfies Record<keyof SkillLimits, { label: string; unit: number }>;
export const skillLimitKeys = Object.keys(skillLimitFields) as (keyof SkillLimits)[];

export function skillLimitError(key: keyof SkillLimits, value: number) {
  const { label, unit } = skillLimitFields[key];
  if (value > skillCaps[key]) return `${label} can’t exceed ${skillCaps[key] / unit} per run.`;
  if (!Number.isFinite(value) || value < 1) return `${label} must be greater than zero.`;
  if (!Number.isSafeInteger(value)) return key === "milliseconds" ? "Enter a time to the nearest millisecond." : `${label} must be a whole number.`;
}

export const skillDraftActions = ["create", "update", "disable", "enable", "remove"] as const;
export type SkillDraftAction = typeof skillDraftActions[number];
export type SkillDraftSave = { fields?: SkillFields };
export type SkillDraftCardData = { action: SkillDraftAction; fields: SkillFields } & (
  { state: "ready" | "stale" } | { state: "saved"; saved: { name: string; revision: number } }
);

export type SkillSource = { number: number; url: string; title: string; date?: string };
export type UnreadSkillPage = { url: string; reason: string; site?: string };
export type ResearchFinding = { id: string; part: string; text: string; source: number };
export type ResearchPassage = { id: string; passage: string; source: SkillSource };
export type ResearchEvidence = {
  scope: string;
  reportRevision: number;
  reportLink: string;
  findings: ResearchFinding[];
  sources: SkillSource[];
  shortParts: { part: string; sites: number; required: number }[];
  unreadCount: number;
};
export type SkillReport = {
  markdown: string;
  summary: string;
  sources: SkillSource[];
  unread: UnreadSkillPage[];
  partial: boolean;
  shortParts?: ResearchEvidence["shortParts"];
};

export const researchPreviewLimits = { question: 2000, query: 300, queries: skillCaps.searches, urls: skillCaps.pages + skillCaps.failedReads } as const;
export type ResearchPreview = { revision: number; question: string; queries: string[]; urls: string[] };
export type ResearchApproval = Pick<ResearchPreview, "revision">;
export type SkillOffer = { name: string; question: string; unavailable?: string; preview?: ResearchPreview };
export type SkillRun = {
  conversationId: number;
  status: "running" | "stopping" | "stopped" | "completed" | "failed";
  progress: string;
  result?: { summary: string; partial: boolean; evidence?: ResearchEvidence };
};
export type SkillCard = { offer: SkillOffer; run?: SkillRun };
