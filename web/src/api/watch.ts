import { queryOptions } from "@tanstack/react-query";
import type { Watch, WatchConfiguration, WatchDraft } from "../../../shared/contracts/watch.ts";
import { apiFetch } from "./auth.ts";

const watchesPath = "/api/watches";
const watchPath = (id: string) => `${watchesPath}/${encodeURIComponent(id)}`;
const draftPath = (threadId: number, entryId: number) => `/api/conversations/${threadId}/watch-drafts/${entryId}`;
const refreshInterval = 3_000;

async function request<T>(path: string, signal?: AbortSignal, method = "GET", body?: object): Promise<T> {
  const response = await apiFetch(path, {
    signal, method,
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (response.ok) return response.json();
  const error = await response.json().catch(() => null);
  throw new Error(response.status >= 400 && response.status < 500 && typeof error?.error === "string"
    ? error.error : "Couldn’t reach watches. Try again.");
}

export const watchesQuery = queryOptions({
  queryKey: ["watches"],
  queryFn: ({ signal }) => request<{ watches: Watch[] }>(watchesPath, signal),
  refetchInterval: refreshInterval,
});

export const watchQuery = (id: string) => queryOptions({
  queryKey: ["watch", id],
  queryFn: ({ signal }) => request<Watch>(watchPath(id), signal),
  refetchInterval: (query) => query.state.data?.state === "active" ? refreshInterval : false,
});

export const watchDraftQuery = (threadId: number, entryId: number) => queryOptions({
  queryKey: ["watch-draft", threadId, entryId],
  queryFn: ({ signal }) => request<WatchDraft>(draftPath(threadId, entryId), signal),
  refetchInterval: (query) => !query.state.data?.watch || query.state.data.watch.state === "active" ? refreshInterval : false,
});

export function editWatchDraft(threadId: number, entryId: number, revision: number, configuration: WatchConfiguration) {
  return request<WatchDraft>(draftPath(threadId, entryId), AbortSignal.timeout(15_000), "PUT", { revision, configuration });
}

export function previewWatchDraft(threadId: number, entryId: number, revision: number) {
  return request<WatchDraft>(`${draftPath(threadId, entryId)}/preview`, AbortSignal.timeout(15_000), "POST", { revision });
}

export function startWatchDraft(threadId: number, entryId: number, revision: number, previewId: string) {
  return request<WatchDraft>(`${draftPath(threadId, entryId)}/start`, AbortSignal.timeout(15_000), "POST", { revision, previewId });
}

export function cancelWatch(id: string, revision: number) {
  return request<Watch>(`${watchPath(id)}/cancel`, AbortSignal.timeout(15_000), "POST", { revision });
}
