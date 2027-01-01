import { queryOptions } from "@tanstack/react-query";
import type { ChatCapabilities, ChatControl, ChatControls, ChatProject, ChatRevision, ChatRevisionAccepted, ChatVisibility, ChatVisibilityChange, ConversationList, ConversationScope, ConversationSummary, CreateMemory, MemoryList, ProjectInput, ProjectList, RetryTurn, Transcript, Turn, TurnAccepted, TurnContext, UpdateMemory } from "../../../shared/contracts/chat.ts";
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

export const hiddenChatsQuery = queryOptions({
  queryKey: ["hidden-chats"],
  queryFn: async ({ signal }) => readJson<ConversationList>(await apiFetch(`${conversationsUrl}/hidden`, { signal })),
});

export async function getConversation(id: number, signal: AbortSignal) {
  for (const delay of [200, 400, 800]) {
    try {
      return await readJson<ConversationSummary & Partial<ChatVisibility>>(await apiFetch(conversationUrl(id), { signal }));
    } catch (error) {
      if (signal.aborted || error instanceof ChatRequestError && error.status < 500) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  signal.throwIfAborted();
  return readJson<ConversationSummary & Partial<ChatVisibility>>(await apiFetch(conversationUrl(id), { signal }));
}

async function post<T>(url: string, body: object, method = "POST") {
  return readJson<T>(await apiFetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  }));
}

export function changeChatVisibility(id: number, change: ChatVisibilityChange) {
  return post<ChatVisibility>(`${conversationUrl(id)}/visibility`, change, "PATCH");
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

export async function submitTurn(turn: Turn, id?: number, combined = false, context?: ConversationScope): Promise<TurnAccepted & { conversationId: number }> {
  if (id === undefined && (combined || context?.mode)) {
    try {
      return await post(`${conversationsUrl}/first-turn`, { ...turn, ...context });
    } catch (error) {
      if (context?.mode || !(error instanceof ChatRequestError && error.status === 404)) throw error;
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

export type MemoryChange =
  | CreateMemory
  | (UpdateMemory & { id: string })
  | { id: string };

export async function updateMemory(change: MemoryChange) {
  if (!("id" in change)) return post<MemoryList>(memoriesUrl, change);
  if ("text" in change) {
    const { id, ...body } = change;
    return post<MemoryList>(`${memoriesUrl}/${encodeURIComponent(id)}`, body, "PATCH");
  }
  return readJson<MemoryList>(await apiFetch(`${memoriesUrl}/${encodeURIComponent(change.id)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(15_000),
  }));
}

const projectsUrl = "/api/chat/projects";
export const projectsQuery = queryOptions({
  queryKey: ["chat", "projects"],
  queryFn: async ({ signal }) => readJson<ProjectList>(await apiFetch(projectsUrl, { signal })),
});

export function saveProject(fields: ProjectInput, base?: ChatProject) {
  return base ? post<ProjectList>(`${projectsUrl}/${encodeURIComponent(base.id)}`, { ...fields, baseRevision: base.revision }, "PATCH")
    : post<ProjectList>(projectsUrl, fields);
}

export const retrievedContextQuery = (id: number, entryId: number) => queryOptions({
  queryKey: ["chat", id, "retrieved-context", entryId],
  queryFn: async ({ signal }) => readJson<TurnContext>(
    await apiFetch(`${conversationUrl(id)}/context?entryId=${entryId}`, { signal }),
  ),
});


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

export async function chatContext(id: number, entryId: number, signal = AbortSignal.timeout(15_000)) {
  return readJson<Transcript>(await apiFetch(`${conversationUrl(id)}/messages?around=${entryId}`, { signal }));
}
