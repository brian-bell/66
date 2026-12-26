import { queryOptions } from "@tanstack/react-query";
import { morningBriefingId, type CreateRoutine, type BriefingRoutine, type RoutineDraft, type RoutineDraftPreview, type Schedule, type SchedulePreview } from "../../../shared/contracts/routine.ts";
import { apiFetch } from "./auth.ts";

const path = (id: string) => `/api/routines/${encodeURIComponent(id)}`;

async function read<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error((response.status === 409 || response.status === 400) ? body?.error ?? "Review the updated schedule." : "The schedule request failed. Try again.");
  }
  return response.json();
}

async function post<T>(url: string, body: object, signal?: AbortSignal) {
  return read<T>(await apiFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  }));
}

export const routinesQuery = queryOptions({
  queryKey: ["routine-list"],
  queryFn: async ({ signal }) => read<BriefingRoutine[]>(await apiFetch("/api/routines", { signal })),
});

export const routineQuery = (id: string) => queryOptions({
  queryKey: ["routine", id],
  queryFn: async ({ signal }) => read<BriefingRoutine>(await apiFetch(path(id), { signal })),
});
export const morningRoutine = routineQuery(morningBriefingId);

export const schedulePreview = (id: string, schedule: Schedule, revision: number) => queryOptions({
  queryKey: ["schedule-preview", id, revision, schedule],
  queryFn: ({ signal }) => post<SchedulePreview>(`${path(id)}/preview`, schedule, signal),
});

export const createRoutine = (draft: CreateRoutine) => post<BriefingRoutine>("/api/routines", draft);
export const saveSchedule = (id: string, schedule: Schedule, version: string, enable: boolean) =>
  post<BriefingRoutine>(path(id), { schedule, version, enable });
export const pauseSchedule = (id: string, revision: number) => post<BriefingRoutine>(`${path(id)}/pause`, { revision });

const draftPath = (threadId: number, entryId: number) => `/api/conversations/${threadId}/routine-drafts/${entryId}`;

export const routineDraftQuery = (threadId: number, entryId: number) => queryOptions({
  queryKey: ["routine-draft", threadId, entryId],
  queryFn: async ({ signal }) => read<RoutineDraftPreview>(await apiFetch(draftPath(threadId, entryId), { signal })),
});

export const updateRoutineDraft = (threadId: number, entryId: number, draft: RoutineDraft, revision: number) =>
  post<RoutineDraftPreview>(draftPath(threadId, entryId), {
    draft: { ...draft, webSources: draft.webSources?.map(({ url }) => ({ url })) }, revision,
  });

export const confirmRoutineDraft = (threadId: number, entryId: number, revision: number, version: string, enable: boolean) =>
  post<BriefingRoutine>(`${draftPath(threadId, entryId)}/confirm`, { revision, version, enable });
