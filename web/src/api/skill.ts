import { queryOptions } from "@tanstack/react-query";
import type { ResearchPassage, ResearchPreview, SkillCard, SkillDraftCardData, SkillDraftSave, SkillRun } from "../../../shared/contracts/skill.ts";
import { apiFetch } from "./auth.ts";

const offerPath = (threadId: number, entryId: number) => `/api/conversations/${threadId}/skill-offers/${entryId}`;
const runPath = (threadId: number) => `/api/conversations/${threadId}/skill`;
const draftPath = (threadId: number, entryId: number) => `/api/conversations/${threadId}/skill-drafts/${entryId}`;

export const skillDraftQuery = (threadId: number, entryId: number) => queryOptions({
  queryKey: ["skill-draft", threadId, entryId],
  queryFn: async ({ signal }): Promise<SkillDraftCardData> => {
    const response = await apiFetch(draftPath(threadId, entryId), { signal });
    if (!response.ok) throw new Error("Couldn’t load this skill draft.");
    return response.json();
  },
});

export class SkillDraftReload extends Error {}

export async function saveSkillDraft(threadId: number, entryId: number, draft: SkillDraftSave): Promise<SkillDraftCardData> {
  const response = await apiFetch(draftPath(threadId, entryId), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    if (response.status === 409) throw new SkillDraftReload(body?.error ?? "Reload the draft before continuing.");
    throw new Error(response.status === 400 && typeof body?.error === "string" ? body.error : "Couldn’t save this skill draft. Try again.");
  }
  return response.json();
}

async function read<T>(path: string, method: "GET" | "POST" | "PUT", signal?: AbortSignal, input?: unknown): Promise<T> {
  const response = await apiFetch(path, { method, signal,
    ...(input !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error((response.status === 400 || response.status === 409) && typeof body?.error === "string"
      ? body.error : "Couldn’t reach this skill run. Try again.");
  }
  return response.json();
}

export const skillWorking = (run?: SkillRun) => run?.status === "running" || run?.status === "stopping";
export const skillOfferQuery = (threadId: number, entryId: number) => queryOptions({
  queryKey: ["skill-offer", threadId, entryId],
  queryFn: ({ signal }) => read<SkillCard>(offerPath(threadId, entryId), "GET", signal),
  refetchInterval: (query) => skillWorking(query.state.data?.run) ? 1_000 : query.state.data?.offer.preview && !query.state.data.run ? 5_000 : false,
});
export const skillRunQuery = (threadId: number) => queryOptions({
  queryKey: ["skill-run", threadId],
  queryFn: ({ signal }) => read<SkillRun>(runPath(threadId), "GET", signal),
  refetchInterval: (query) => skillWorking(query.state.data) ? 1_000 : false,
});
export const skillEvidenceQuery = (threadId: number, entryId: number, revision: number, evidenceId: string) => queryOptions({
  queryKey: ["skill-evidence", threadId, entryId, revision, evidenceId],
  queryFn: ({ signal }) => read<ResearchPassage>(
    `${offerPath(threadId, entryId)}/evidence/${encodeURIComponent(evidenceId)}`, "GET", signal,
  ),
  staleTime: Infinity,
});
export function actOnSkillOffer(threadId: number, entryId: number, action: { type: "start"; revision: number } | { type: "stop" }) {
  return read<SkillCard>(`${offerPath(threadId, entryId)}/${action.type}`, "POST", AbortSignal.timeout(15_000),
    action.type === "start" ? { revision: action.revision } : undefined);
}
export function editSkillOffer(threadId: number, entryId: number, preview: ResearchPreview) {
  return read<SkillCard>(offerPath(threadId, entryId), "PUT", AbortSignal.timeout(15_000), preview);
}
export function stopSkillRun(threadId: number) {
  return read<SkillRun>(`${runPath(threadId)}/stop`, "POST", AbortSignal.timeout(15_000));
}
