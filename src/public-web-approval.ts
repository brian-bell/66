import { UserEntry, type EntryRecord } from "@earendil-works/pi-durable";
import { routineSourceUrl } from "../shared/contracts/routine-web.ts";
import { displayUserContent } from "./chat-content.ts";

const urlsInText = /https?:\/\/[^\s<>"'\])]+/gi;
const privateContext = /\b(?:private|confidential|internal|password|passphrase|passcode|secret|credentials?|api[_ -]?key|token|spending (?:cap|limit)|(?:my|our) budget|do not share|never share)\b|[$€£]|[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+/iu;
const publicRequest = /\b(?:search|look\s*up|find|check|verify|read|open|visit|get|consult|browse|research|web|public|official|release notes)\b/i;

function latestTurn(entries: readonly EntryRecord[]) {
  const index = entries.findIndex(UserEntry.is);
  if (index < 0) return { text: "", results: [] };
  const user = entries[index]?.model?.find((message) => message.role === "user");
  return { text: user ? displayUserContent(user.content).text : "", results: entries.slice(0, index) };
}

function admissibleUrl(value: unknown) {
  const url = routineSourceUrl(value);
  if (!url) return;
  for (const key of new URL(url).searchParams.keys()) {
    if (/^(?:auth|key|code|session|sig|signature|access[_-]?token)$/i.test(key) || privateContext.test(key)) return;
  }
  return url;
}

export function ownerPublicTerm(query: unknown, entries: readonly EntryRecord[]) {
  if (typeof query !== "string" || !query || query.length > 300 || query.trim() !== query || /[\p{Cc}\p{Cf}]/u.test(query)) return false;
  const { text } = latestTurn(entries);
  if (!text || privateContext.test(text) || !publicRequest.test(text)) return false;
  if (query.includes("://")) {
    const url = admissibleUrl(query);
    return Boolean(url && explicitUrls(text).includes(url));
  }
  const topic = text.replace(urlsInText, " ");
  const isWord = (character: string) => /[\p{L}\p{N}_-]/u.test(character);
  for (let offset = topic.indexOf(query); offset >= 0; offset = topic.indexOf(query, offset + 1)) {
    if (!isWord(topic[offset - 1] ?? "") && !isWord(topic[offset + query.length] ?? "")) return true;
  }
  return false;
}

function publicUrls(text: string) {
  return (text.match(urlsInText) ?? []).flatMap((value) => admissibleUrl(value.replace(/[.,;!?]+$/, "")) ?? []);
}

function explicitUrls(text: string) {
  return privateContext.test(text) ? [] : publicUrls(text);
}

export function publicLookupInput(entries: readonly EntryRecord[]) {
  const { text } = latestTurn(entries);
  return { text, urls: publicUrls(text) };
}

export function routinePreviewUrls(entries: readonly EntryRecord[]) {
  const { text, results } = latestTurn(entries);
  const urls = new Set(explicitUrls(text));
  for (const entry of results) {
    for (const message of entry.model ?? []) {
      if (message.role !== "toolResult" || message.toolName !== "search_routine_web" || message.isError || !Array.isArray(message.details)) continue;
      for (const result of message.details) {
        const url = admissibleUrl(result);
        if (url) urls.add(url);
      }
    }
  }
  return urls;
}
