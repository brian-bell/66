export const maxRoutineWebSources = 8;
export const maxRoutineSourceUrl = 2048;
export const maxRoutineInstructions = 1000;
export const maxWebExcerptChars = 6000;

export type WebSourceStatus = "readable" | "reachable" | "unreachable" | "blocked" | "unsupported" | "empty";
export type RoutineWebSource = { url: string; verification?: { status: WebSourceStatus; checkedAt: string } };

export function routineSourceUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > maxRoutineSourceUrl) return;
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port ||
      !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(url.hostname) ||
      /\.(?:localhost|local|internal|test|example|invalid|onion|home|lan)$/i.test(url.hostname)) return;
    url.hash = "";
    if (url.href.length <= maxRoutineSourceUrl) return url.href;
  } catch {
    return;
  }
}

export type WebBriefingPage = {
  url: string;
  status: "available" | "unavailable";
  excerpt?: string;
  excerptTruncated?: boolean;
  title?: string;
  publishedAt?: string;
  updatedAt?: string;
  reason?: "blocked" | "unreachable" | "unsupported" | "empty";
};

export type WebBriefingSource = WebBriefingPage & { articles?: WebBriefingPage[] };
