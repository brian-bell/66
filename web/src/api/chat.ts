import { queryOptions } from "@tanstack/react-query";
import type { ChatCapabilities, ChatControl, ChatControls, ChatRevision, ChatRevisionAccepted, MemoryList, Transcript, ConversationList, ConversationSummary, RetryTurn, Turn, TurnAccepted } from "../../../shared/contracts/chat.ts";
import { apiFetch } from "./auth.ts";

const conversationsUrl = "/api/conversations";
const conversationUrl = (id: number) => `${conversationsUrl}/${id}`;
export const transcriptKey = (id?: number) => ["chat", id, "transcript"] as const;
export const eventUrl = (id: number) => `${conversationUrl(id)}/events`;

export class ChatRequestError extends Error {
  constructor(readonly status: number, message = `Chat request returned ${status}`) {
    super(message);
  }
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new ChatRequestError(response.status, typeof body?.error === "string" ? body.error : undefined);
  }
  return response.json();
}

export const conversationsQuery = queryOptions({
  queryKey: ["conversations"],
  queryFn: async ({ signal }) => readJson<ConversationList>(await apiFetch(conversationsUrl, { signal })),
});

export async function getConversation(id: number, signal: AbortSignal) {
  for (const delay of [200, 400, 800]) {
    try {
      return await readJson<ConversationSummary>(await apiFetch(conversationUrl(id), { signal }));
    } catch (error) {
      if (signal.aborted || error instanceof ChatRequestError && error.status < 500) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  signal.throwIfAborted();
  return readJson<ConversationSummary>(await apiFetch(conversationUrl(id), { signal }));
}

async function post<T>(url: string, body: object) {
  return readJson<T>(await apiFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  }));
}

export async function downloadChat(id: number, archive = false) {
  const response = await apiFetch(`${conversationUrl(id)}/${archive ? "archive" : "export"}`, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new ChatRequestError(response.status);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = archive ? "66-chat-archive.json" : "66-chat.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function submitTurn(turn: Turn, id?: number, combined = false): Promise<TurnAccepted & { conversationId: number }> {
  if (id === undefined && combined) {
    try {
      return await post(`${conversationsUrl}/first-turn`, turn);
    } catch (error) {
      if (!(error instanceof ChatRequestError && error.status === 404)) throw error;
    }
  }
  const conversationId = id ?? (await post<{ id: number }>(conversationsUrl, { requestId: turn.requestId })).id;
  const accepted = await post<TurnAccepted>(`${conversationUrl(conversationId)}/turns`, turn);
  return { ...accepted, conversationId };
}

export function retryTurn(id: number, turn: RetryTurn) {
  return post<TurnAccepted>(`${conversationUrl(id)}/turns/retry`, turn);
}

const lastThreadKey = "66:chat:last-thread";

export function lastOpenedThread() {
  try {
    return localStorage.getItem(lastThreadKey);
  } catch {
    return null;
  }
}

export function rememberThread(id: number) {
  try {
    localStorage.setItem(lastThreadKey, String(id));
  } catch {
    return;
  }
}

export const capabilitiesQuery = queryOptions({
  queryKey: ["chat", "capabilities"],
  queryFn: async ({ signal }) => readJson<ChatCapabilities>(await apiFetch("/api/chat/capabilities", { signal })),
  staleTime: 60_000,
});

export async function chatMessages(id: number, before?: number, signal?: AbortSignal) {
  const url = `${conversationUrl(id)}/messages${before === undefined ? "" : `?before=${before}`}`;
  return readJson<Transcript>(await apiFetch(url, { signal }));
}

export function stopTurn(id: number, submissionId: number) {
  return post<{ stopped: true }>(`${conversationUrl(id)}/stop`, { submissionId });
}

const memoriesUrl = "/api/chat/memories";
export const memoriesQuery = queryOptions({
  queryKey: ["chat", "memories"],
  queryFn: async ({ signal }) => readJson<MemoryList>(await apiFetch(memoriesUrl, { signal })),
});

export async function updateMemory(change: { text: string } | { id: string }) {
  if ("text" in change) return post<MemoryList>(memoriesUrl, change);
  return readJson<MemoryList>(await apiFetch(`${memoriesUrl}/${encodeURIComponent(change.id)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(15_000),
  }));
}


export function updateChatControls(id: number, input: ChatControl) {
  return post<ChatControls>(`${conversationUrl(id)}/controls`, input);
}

export function reviseChat(id: number, input: ChatRevision) {
  return post<ChatRevisionAccepted>(`${conversationUrl(id)}/revisions`, input);
}

export async function searchChat(id: number, query: string, before?: number) {
  const params = new URLSearchParams({ q: query });
  if (before) params.set("before", String(before));
  return readJson<Transcript>(await apiFetch(`${conversationUrl(id)}/search?${params}`, { signal: AbortSignal.timeout(15_000) }));
}

export async function chatContext(id: number, entryId: number) {
  return readJson<Transcript>(await apiFetch(`${conversationUrl(id)}/messages?around=${entryId}`, { signal: AbortSignal.timeout(15_000) }));
}
