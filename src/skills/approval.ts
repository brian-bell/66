import { maxRoutineSourceUrl, routineSourceUrl } from "../../shared/contracts/routine-web.ts";
import { researchPreviewLimits, type ResearchPreview, type Skill } from "../../shared/contracts/skill.ts";

const querySchema = { type: "string", minLength: 1, maxLength: researchPreviewLimits.query, pattern: "\\S" };
const urlSchema = { type: "string", minLength: 1, maxLength: maxRoutineSourceUrl, pattern: "\\S" };
const revisionSchema = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
export const questionSchema = { type: "string", minLength: 1, maxLength: researchPreviewLimits.question, pattern: "\\S" };
export const outboundSchema = {
  queries: { type: "array", maxItems: researchPreviewLimits.queries, items: querySchema },
  urls: { type: "array", maxItems: researchPreviewLimits.urls, items: urlSchema },
};
export const researchPreviewSchema = { type: "object", additionalProperties: false, required: ["revision", "question", "queries", "urls"],
  properties: { revision: revisionSchema, question: questionSchema, ...outboundSchema } };
export const researchApprovalSchema = { type: "object", additionalProperties: false, required: ["revision"],
  properties: { revision: revisionSchema } };

export function publicQuery(text: string) {
  return Boolean(text) && text.length <= researchPreviewLimits.query && !/[\p{Cc}\p{Cf}@]|:\/\//u.test(text);
}

export function normalizePreview(preview: ResearchPreview): ResearchPreview | undefined {
  const question = preview.question.trim();
  const queries = preview.queries.map((query) => query.trim());
  const urls = preview.urls.map(routineSourceUrl);
  if (!question || question.length > researchPreviewLimits.question || queries.length > researchPreviewLimits.queries ||
    urls.length > researchPreviewLimits.urls || !queries.every(publicQuery) || !urls.every((url) => url !== undefined)) return;
  return { revision: preview.revision, question, queries: [...new Set(queries)], urls: [...new Set(urls)] };
}

export function readyPreview(preview: ResearchPreview, skill: Skill) {
  return (preview.queries.length === 0 || skill.abilities.includes("web_search")) &&
    (preview.urls.length === 0 || skill.abilities.includes("read_page")) &&
    (!skill.abilities.length || preview.queries.length > 0 || preview.urls.length > 0);
}
