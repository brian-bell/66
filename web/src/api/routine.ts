import { queryOptions } from "@tanstack/react-query";
import { morningBriefingId, type MorningRoutine, type Schedule, type SchedulePreview } from "../../../shared/contracts/routine.ts";
import { apiFetch } from "./auth.ts";

const path = `/api/routines/${morningBriefingId}`;

async function read<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error(response.status === 409 ? body?.error ?? "Review the updated schedule." : "The schedule request failed. Try again.");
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

export const morningRoutine = queryOptions({
  queryKey: ["morning-routine"],
  queryFn: async ({ signal }) => read<MorningRoutine>(await apiFetch(path, { signal })),
});

export const schedulePreview = (schedule: Schedule, revision: number) => queryOptions({
  queryKey: ["schedule-preview", revision, schedule],
  queryFn: ({ signal }) => post<SchedulePreview>(`${path}/preview`, schedule, signal),
});

export const saveSchedule = (schedule: Schedule, version: string, enable: boolean) =>
  post<MorningRoutine>(path, { schedule, version, enable });
export const pauseSchedule = (revision: number) => post<MorningRoutine>(`${path}/pause`, { revision });
