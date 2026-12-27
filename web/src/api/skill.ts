import { queryOptions } from "@tanstack/react-query";
import type { SkillCard, SkillRun } from "../../../shared/contracts/skill.ts";
import { apiFetch } from "./auth.ts";

const offerPath = (threadId: number, entryId: number) => `/api/conversations/${threadId}/skill-offers/${entryId}`;
const runPath = (threadId: number) => `/api/conversations/${threadId}/skill`;

async function read<T>(path: string, method: "GET" | "POST", signal?: AbortSignal): Promise<T> {
  const response = await apiFetch(path, { method, signal });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error(response.status === 409 && typeof body?.error === "string"
      ? body.error : "Couldn’t reach this skill run. Try again.");
  }
  return response.json();
}

export const skillWorking = (run?: SkillRun) => run?.status === "running" || run?.status === "stopping";
export const skillOfferQuery = (threadId: number, entryId: number) => queryOptions({
  queryKey: ["skill-offer", threadId, entryId],
  queryFn: ({ signal }) => read<SkillCard>(offerPath(threadId, entryId), "GET", signal),
  refetchInterval: (query) => skillWorking(query.state.data?.run) ? 1_000 : false,
});
export const skillRunQuery = (threadId: number) => queryOptions({
  queryKey: ["skill-run", threadId],
  queryFn: ({ signal }) => read<SkillRun>(runPath(threadId), "GET", signal),
  refetchInterval: (query) => skillWorking(query.state.data) ? 1_000 : false,
});
export function actOnSkillOffer(threadId: number, entryId: number, action: "start" | "stop") {
  return read<SkillCard>(`${offerPath(threadId, entryId)}/${action}`, "POST", AbortSignal.timeout(15_000));
}
export function stopSkillRun(threadId: number) {
  return read<SkillRun>(`${runPath(threadId)}/stop`, "POST", AbortSignal.timeout(15_000));
}
