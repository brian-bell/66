import { queryOptions } from "@tanstack/react-query";
import {
  chatFileTypes, isChatImage, maxChatFileSize, maxImageFileSize, type ChatFile, type ChatFileType, type UploadedChatFile,
} from "../../../shared/contracts/chat-files.ts";
import type { ArtifactSummary, ChatArtifact, CreateArtifact, ReviseArtifact } from "../../../shared/contracts/chat-artifacts.ts";
import { apiFetch } from "./auth.ts";
import { ChatRequestError } from "./chat.ts";

const filesUrl = "/api/chat/files";
const artifactsUrl = (id: number) => `/api/conversations/${id}/artifacts`;

async function read<T>(response: Response): Promise<T> {
  if (response.ok) return response.json();
  const body = await response.json().catch(() => undefined);
  throw new ChatRequestError(response.status, typeof body?.error === "string" ? body.error : "The request failed.");
}

function post<T>(url: string, body: object, signal = AbortSignal.timeout(15_000)) {
  return apiFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal }).then(read<T>);
}

export const attachmentsQuery = queryOptions({
  queryKey: ["attachments"],
  queryFn: ({ signal }) => apiFetch(filesUrl, { signal }).then(read<{ files: ChatFile[] }>),
});

const fileExtensions: Record<string, ChatFileType> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain", md: "text/markdown", csv: "text/csv",
};

export function attachmentType(file: File) {
  if ((chatFileTypes as readonly string[]).includes(file.type)) return file.type as ChatFileType;
  return fileExtensions[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
}

function fileAsDataUrl(file: Blob, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.addEventListener("abort", abort, { once: true });
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Couldn’t open the file."));
    reader.onabort = () => reject(signal.reason);
    reader.onloadend = () => signal.removeEventListener("abort", abort);
    reader.readAsDataURL(file);
  });
}

export async function uploadAttachment(file: File, images: boolean, pages: number[] | undefined, signal: AbortSignal) {
  const mimeType = attachmentType(file);
  if (!mimeType) throw new Error("Choose a PNG, JPEG, PDF, DOCX, text, Markdown or CSV file.");
  if (isChatImage(mimeType) && !images) throw new Error("This model does not accept images.");
  const limit = isChatImage(mimeType) ? maxImageFileSize : maxChatFileSize;
  if (!file.size || file.size > limit) throw new Error(`Choose a nonempty file up to ${limit / 1024 / 1024} MB.`);
  const url = await fileAsDataUrl(file, signal);
  return post<UploadedChatFile>(filesUrl, { name: file.name, mimeType, data: url.split(",")[1], pages }, signal);
}

export async function getAttachment(id: string, signal = AbortSignal.timeout(15_000)) {
  const response = await apiFetch(`${filesUrl}/${id}`, { signal });
  if (!response.ok) throw new ChatRequestError(response.status, "Couldn’t open the attachment.");
  return response.blob();
}

export async function attachmentImage(id: string, signal: AbortSignal) {
  return fileAsDataUrl(await getAttachment(id, signal), signal);
}

export async function downloadAttachment(id: string, name: string) {
  const url = URL.createObjectURL(await getAttachment(id));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function deleteAttachment(id: string) {
  const response = await apiFetch(`${filesUrl}/${id}`, { method: "DELETE", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new ChatRequestError(response.status, "Couldn’t delete the attachment.");
}

export const artifactsQuery = (id: number) => queryOptions({
  queryKey: ["artifacts", id],
  queryFn: ({ signal }) => apiFetch(artifactsUrl(id), { signal }).then(read<{ artifacts: ArtifactSummary[] }>),
  refetchInterval: 3000,
});

export function getArtifact(threadId: number, id: string, signal?: AbortSignal) {
  return apiFetch(`${artifactsUrl(threadId)}/${id}`, { signal }).then(read<ChatArtifact>);
}

export function createArtifact(threadId: number, input: CreateArtifact) {
  return post<ArtifactSummary>(artifactsUrl(threadId), input);
}

export function reviseArtifact(threadId: number, id: string, input: ReviseArtifact) {
  return post<ArtifactSummary>(`${artifactsUrl(threadId)}/${id}`, input);
}
