import { Resolver } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { Parser } from "htmlparser2";
import { routineSourceUrl, type WebBriefingSource, type WebSourceStatus } from "../shared/contracts/routine-web.ts";

type SearchHit = { url: string; title: string; description: string };
export type RoutineWeb = {
  search?: (query: string) => Promise<SearchHit[]>;
  verify: (source: string) => Promise<WebSourceStatus>;
};

const deadlineMs = 5_000;
const redirectStatus = new Set([301, 302, 303, 307, 308]);
const ipv4Blocked = new BlockList();
const ipv4Reserved = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3], ["168.63.129.16", 32],
] as const;
for (const [subnet, prefix] of ipv4Reserved) ipv4Blocked.addSubnet(subnet, prefix, "ipv4");
const ipv6Global = new BlockList();
ipv6Global.addSubnet("2000::", 3, "ipv6");
const ipv6Blocked = new BlockList();
for (const [subnet, prefix] of [["2001::", 23], ["2002::", 16], ["3fff::", 20]] as const) {
  ipv6Blocked.addSubnet(subnet, prefix, "ipv6");
}

export function isPublicSourceAddress(address: string) {
  const family = isIP(address);
  return family === 4 ? !ipv4Blocked.check(address, "ipv4")
    : family === 6 && ipv6Global.check(address, "ipv6") && !ipv6Blocked.check(address, "ipv6");
}

async function resolvePublicHost(hostname: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const resolver = new Resolver();
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const answers = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]);
    signal.throwIfAborted();
    return answers.flatMap((answer) => answer.status === "fulfilled" ? answer.value : []);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

type PublicResponse = { status: number; location?: string; contentType?: string; text?: string };
const maxSourceBytes = 256 * 1024;
const maxExcerpt = 2800;

function readResponse(url: URL, address: string, signal: AbortSignal, readContent = false) {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const family = isIP(address);
  return new Promise<PublicResponse>((resolve, reject) => {
    const outgoing = request(url, {
      agent: false, signal, family,
      lookup: (_name, options, callback) => {
        if (options.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      },
      headers: { ...(readContent ? { "Accept-Encoding": "identity" } : { Range: "bytes=0-1023" }),
        "User-Agent": "66 routine web source" },
    }, (incoming) => {
      const status = incoming.statusCode ?? 0;
      const response = { status, location: incoming.headers.location, contentType: incoming.headers["content-type"] };
      if (!readContent || status < 200 || status >= 300 || !supportedContent(response.contentType) ||
        (incoming.headers["content-encoding"] && incoming.headers["content-encoding"] !== "identity")) {
        resolve(response);
        incoming.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => resolve({ ...response, text: Buffer.concat(chunks).toString("utf8") });
      incoming.on("error", reject);
      incoming.on("end", finish);
      incoming.on("data", (chunk: Buffer) => {
        const prefix = chunk.subarray(0, maxSourceBytes - size);
        chunks.push(prefix);
        size += prefix.length;
        if (size === maxSourceBytes) {
          finish();
          incoming.destroy();
        }
      });
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

function supportedContent(contentType?: string) {
  return /^(?:text\/(?:html|plain|markdown|xml)|application\/(?:xhtml\+xml|xml|rss\+xml|atom\+xml|json))(?:\s*;|$)/i.test(contentType ?? "");
}

async function readPublicSource(source: string, signal: AbortSignal, resolveHost: typeof resolvePublicHost,
  request: typeof readResponse, readContent = false): Promise<PublicResponse | "blocked" | "unreachable"> {
  let current = source;
  try {
    for (let redirects = 0; redirects <= 4; redirects++) {
      const safe = routineSourceUrl(current);
      if (!safe) return "blocked";
      const url = new URL(safe);
      const addresses = await resolveHost(url.hostname, signal);
      if (addresses.some((address) => !isPublicSourceAddress(address))) return "blocked";
      if (!addresses[0]) return "unreachable";
      const response = await request(url, addresses[0], signal, readContent);
      if (!response.location || !redirectStatus.has(response.status)) return response;
      current = new URL(response.location, safe).href;
    }
  } catch {
    return "unreachable";
  }
  return "unreachable";
}

export async function verifyRoutineWebSource(source: string, resolveHost = resolvePublicHost,
  request = readResponse): Promise<WebSourceStatus> {
  const response = await readPublicSource(source, AbortSignal.timeout(deadlineMs), resolveHost, request);
  if (typeof response === "string") return response;
  return response.status >= 200 && response.status < 300 ? "reachable" : "unreachable";
}

function extractExcerpt(text: string, contentType: string) {
  if (/plain|markdown|json/i.test(contentType)) return plainText(text, maxExcerpt);
  const ignored = new Set(["script", "style", "noscript", "svg", "nav", "footer", "head", "template"]);
  let ignoredDepth = 0;
  let mainDepth = 0;
  const primary: string[] = [];
  const all: string[] = [];
  const parser = new Parser({
    onopentag(name) {
      if (ignored.has(name)) ignoredDepth++;
      if (name === "main" || name === "article") mainDepth++;
    },
    onclosetag(name) {
      if (ignored.has(name)) ignoredDepth--;
      if (name === "main" || name === "article") mainDepth--;
    },
    ontext(chunk) {
      if (ignoredDepth || !chunk.trim()) return;
      all.push(chunk);
      if (mainDepth) primary.push(chunk);
    },
  }, { xmlMode: /xml/i.test(contentType) });
  parser.end(text);
  return (primary.length ? primary : all).join(" ").replace(/\s+/g, " ").trim().slice(0, maxExcerpt);
}

export async function readRoutineWebSource(url: string, signal: AbortSignal, resolveHost = resolvePublicHost,
  request = readResponse): Promise<WebBriefingSource> {
  const response = await readPublicSource(url, AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]), resolveHost, request, true);
  if (typeof response === "string") return { url, status: "unavailable", reason: response };
  if (response.status < 200 || response.status >= 300) return { url, status: "unavailable", reason: "unreachable" };
  if (response.text === undefined || !supportedContent(response.contentType)) return { url, status: "unavailable", reason: "unsupported" };
  const excerpt = extractExcerpt(response.text, response.contentType!);
  return excerpt ? { url, status: "available", excerpt } : { url, status: "unavailable", reason: "empty" };
}

function plainText(value: unknown, limit: number) {
  return typeof value === "string" ? value.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

export function openRoutineWeb(apiKey?: string, fetchSearch = globalThis.fetch): RoutineWeb {
  return {
    verify: verifyRoutineWebSource,
    search: apiKey ? async (query) => {
      const url = new URL("https://api.search.brave.com/res/v1/web/search");
      url.searchParams.set("q", query);
      url.searchParams.set("count", "6");
      const response = await fetchSearch(url, {
        headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
        redirect: "error", signal: AbortSignal.timeout(deadlineMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Web search request failed");
      }
      const json = await response.json() as { web?: { results?: { url?: unknown; title?: unknown; description?: unknown }[] } };
      return (json.web?.results ?? []).slice(0, 6).flatMap((hit) => {
        const link = routineSourceUrl(hit.url);
        return link ? [{ url: link, title: plainText(hit.title, 160), description: plainText(hit.description, 300) }] : [];
      });
    } : undefined,
  };
}
