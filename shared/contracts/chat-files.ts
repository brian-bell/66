export const maxChatFiles = 4;
export const maxChatFileSize = 6 * 1024 * 1024;
export const maxImageFileSize = 3 * 1024 * 1024;
export const maxChatFilePages = 12;
export const maxChatFileText = 12_000;

export const chatFileTypes = [
  "image/png", "image/jpeg", "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain", "text/markdown", "text/csv",
] as const;

export type ChatFileType = typeof chatFileTypes[number];
export type ChatFile = { id: string; name: string; mimeType: ChatFileType; size: number };
export type ChatFilePreview = { kind: "image" } |
  { kind: "text"; text: string; pages?: number[]; pageCount?: number; truncated?: boolean };
export type UploadedChatFile = ChatFile & { preview: ChatFilePreview };
export type UploadChatFile = { name: string; mimeType: ChatFileType; data: string; pages?: number[] };
export type ChatParts = { version: 1; items: { type: "file"; id: string; file?: ChatFile }[] };

export function isChatImage(mimeType: string): mimeType is "image/png" | "image/jpeg" {
  return mimeType === "image/png" || mimeType === "image/jpeg";
}
