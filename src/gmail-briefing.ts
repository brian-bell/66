import { setTimeout } from "node:timers/promises";
import { gmailMessageIdPattern, type GmailCandidate, type GmailResult } from "../shared/contracts/briefing.ts";
import { GoogleConnectionRequired, type GoogleReader } from "./google.ts";

export const defaultGmailQuery = "in:inbox is:unread newer_than:7d -from:me -category:promotions -category:social";
const maxCandidates = 8;
const maxPages = 2;
const messageId = new RegExp(gmailMessageIdPattern);
const apiBase = "https://gmail.googleapis.com/gmail/v1/users/me/";
const maxMessageBytes = 1_000_000;

type MessageReference = { id?: string; threadId?: string };
type MessageList = { messages?: MessageReference[]; nextPageToken?: string };
type Metadata = { internalDate?: string; payload?: { headers?: { name?: string; value?: string }[] } };
type MessagePart = { mimeType?: string; filename?: string; body?: { data?: string }; parts?: MessagePart[] };
type MessageBody = { snippet?: string; payload?: MessagePart };

class GmailApiDisabled extends Error {}

export type DraftReplyInput = { subject: string; excerpt: string };
export type DraftReply = (input: DraftReplyInput, signal: AbortSignal) => Promise<string>;

async function requestGmail<T>(google: GoogleReader, url: URL, signal: AbortSignal, maxBytes?: number): Promise<T> {
  let response = await google.get(url, signal);
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel();
    await setTimeout(300, undefined, { signal });
    response = await google.get(url, signal);
  }
  if (response.ok) return maxBytes ? boundedJson<T>(response, maxBytes) : response.json() as Promise<T>;
  if (response.status === 403) {
    const { error } = await response.json().catch(() => ({})) as {
      error?: { details?: { reason?: string }[]; errors?: { reason?: string }[] };
    };
    if (error?.details?.some(({ reason }) => reason === "SERVICE_DISABLED") ||
      error?.errors?.some(({ reason }) => reason === "accessNotConfigured")) throw new GmailApiDisabled();
    if (error?.details?.some(({ reason }) => reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT")) {
      throw new GoogleConnectionRequired("connect");
    }
  } else {
    await response.body?.cancel();
  }
  throw new Error("Gmail request failed");
}

async function boundedJson<T>(response: Response, maxBytes: number): Promise<T> {
  if (!response.body) throw new Error("Gmail response was empty");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("Gmail response exceeded size limit");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8")) as T;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function endpoint(path: string, params: Record<string, string>) {
  const url = new URL(path, apiBase);
  url.search = new URLSearchParams(params).toString();
  return url;
}

function cleanHeader(value: string | undefined, fallback: string) {
  return value?.replace(/\s+/g, " ").trim().slice(0, 240) || fallback;
}

async function getCandidate(google: GoogleReader, id: string, threadId: string, account: string, signal: AbortSignal) {
  const url = endpoint(`messages/${id}`, {
    format: "metadata", fields: "internalDate,payload(headers(name,value))",
    metadataHeaders: "Subject",
  });
  url.searchParams.append("metadataHeaders", "From");
  const info = await requestGmail<Metadata>(google, url, signal);
  const readHeader = (name: string) => info.payload?.headers?.find((header) => header.name?.toLowerCase() === name)?.value;
  const receivedAt = info.internalDate && /^(?:[0-9]{1,15})$/.test(info.internalDate)
    ? new Date(Number(info.internalDate)).toISOString() : undefined;
  return {
    id,
    subject: cleanHeader(readHeader("subject"), "(No subject)"),
    from: cleanHeader(readHeader("from"), "Unknown sender"),
    receivedAt,
    url: `https://mail.google.com/mail/u/${encodeURIComponent(account)}/#all/${threadId}`,
  } satisfies GmailCandidate;
}

async function matchingMessages(google: GoogleReader, query: string, signal: AbortSignal) {
  const refs = new Map<string, string>();
  const url = endpoint("messages", { q: query, maxResults: "25", fields: "messages(id,threadId),nextPageToken" });
  for (let page = 0; page < maxPages; page++) {
    try {
      const result = await requestGmail<MessageList>(google, url, signal);
      if (!Array.isArray(result.messages ?? [])) throw new Error("Invalid Gmail result");
      for (const { id, threadId } of result.messages ?? []) {
        if (id && threadId && messageId.test(id) && messageId.test(threadId) && !refs.has(threadId)) refs.set(threadId, id);
        if (refs.size === maxCandidates) return { refs, limited: false };
      }
      if (!result.nextPageToken) return { refs, limited: false };
      url.searchParams.set("pageToken", result.nextPageToken);
    } catch (error) {
      if (!refs.size) throw error;
      break;
    }
  }
  return { refs, limited: true };
}

export async function collectGmail(google: GoogleReader, query: string, signal: AbortSignal): Promise<GmailResult> {
  try {
    const { refs, limited } = await matchingMessages(google, query, signal);
    if (!refs.size) return { status: limited ? "partial" : "available", query, candidates: [] };
    const { emailAddress } = await requestGmail<{ emailAddress?: string }>(
      google, endpoint("profile", { fields: "emailAddress" }), signal);
    if (!emailAddress || !/^[^\s/@]+@[^\s/@]+$/.test(emailAddress)) throw new Error("Gmail profile has no address");
    const responses = await Promise.allSettled([...refs].map(([threadId, id]) =>
      getCandidate(google, id, threadId, emailAddress, signal)));
    const candidates = responses.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    if (candidates.length) return { status: limited || candidates.length < refs.size ? "partial" : "available", query, candidates };
    const rejected = responses.find((result) => result.status === "rejected");
    throw rejected?.reason ?? new Error("No Gmail headers available");
  } catch (error) {
    const reason = error instanceof GoogleConnectionRequired ? error.reason
      : error instanceof GmailApiDisabled ? "api_disabled" : "unavailable";
    return { status: "unavailable", reason, query, candidates: [] };
  }
}

function plainText(part?: MessagePart): string | undefined {
  if (!part || part.filename) return;
  if (part.mimeType === "text/plain" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  for (const child of part.parts ?? []) {
    const text = plainText(child);
    if (text?.trim()) return text;
  }
}

export async function gmailReplyExcerpt(google: GoogleReader, id: string, signal: AbortSignal) {
  if (!messageId.test(id)) throw new Error("Invalid Gmail message ID");
  const partFields = "mimeType,filename,body(data)";
  const url = endpoint(`messages/${id}`, {
    format: "full", fields: `snippet,payload(${partFields},parts(${partFields},parts(${partFields})))`,
  });
  const message = await requestGmail<MessageBody>(google, url, signal, maxMessageBytes);
  const excerpt = (plainText(message.payload)?.trim() || message.snippet?.trim())?.slice(0, 4000);
  if (!excerpt) throw new Error("No text excerpt is available");
  return excerpt;
}
