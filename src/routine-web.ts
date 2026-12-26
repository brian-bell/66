import { Resolver } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { DomUtils, parseDocument, Parser } from "htmlparser2";
import { maxWebExcerptChars, routineSourceUrl, type WebBriefingPage, type WebBriefingSource, type WebSourceStatus } from "../shared/contracts/routine-web.ts";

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

type PublicResponse = { status: number; location?: string; contentType?: string; text?: string; truncated?: boolean };
const maxSourceBytes = 256 * 1024;
const maxLinkedArticles = 3;

function readResponse(url: URL, address: string, signal: AbortSignal) {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const family = isIP(address);
  return new Promise<PublicResponse>((resolve, reject) => {
    const outgoing = request(url, {
      agent: false, signal, family,
      lookup: (_name, options, callback) => {
        if (options.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      },
      headers: { "Accept-Encoding": "identity", "User-Agent": "66 routine web source" },
    }, (incoming) => {
      const status = incoming.statusCode ?? 0;
      const response = { status, location: incoming.headers.location, contentType: incoming.headers["content-type"] };
      if (status < 200 || status >= 300 || !supportedContent(response.contentType) ||
        (incoming.headers["content-encoding"] && incoming.headers["content-encoding"] !== "identity")) {
        resolve(response);
        incoming.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = (truncated = false) => resolve({ ...response, text: Buffer.concat(chunks).toString("utf8"), truncated });
      incoming.on("error", reject);
      incoming.on("end", () => finish());
      incoming.on("data", (chunk: Buffer) => {
        const prefix = chunk.subarray(0, maxSourceBytes - size);
        chunks.push(prefix);
        size += prefix.length;
        if (prefix.length < chunk.length) {
          finish(true);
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
  request: typeof readResponse): Promise<(PublicResponse & { finalUrl: string }) | "blocked" | "unreachable"> {
  let current = source;
  try {
    for (let redirects = 0; redirects <= 4; redirects++) {
      const safe = routineSourceUrl(current);
      if (!safe) return "blocked";
      const url = new URL(safe);
      const addresses = await resolveHost(url.hostname, signal);
      if (addresses.some((address) => !isPublicSourceAddress(address))) return "blocked";
      if (!addresses[0]) return "unreachable";
      const response = await request(url, addresses[0], signal);
      if (!response.location || !redirectStatus.has(response.status)) return { ...response, finalUrl: safe };
      current = new URL(response.location, safe).href;
    }
  } catch {
    return "unreachable";
  }
  return "unreachable";
}

export async function verifyRoutineWebSource(source: string, resolveHost = resolvePublicHost,
  request = readResponse): Promise<WebSourceStatus> {
  const { page: result } = await readWebPage(source, undefined, resolveHost, request);
  return result.status === "available" ? "readable" : result.reason ?? "unreachable";
}

function extractExcerpt(text: string, contentType: string) {
  if (/plain|markdown|json/i.test(contentType)) return plainText(text);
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
  return (primary.length ? primary : all).join(" ").replace(/\s+/g, " ").trim();
}

function rankArticleLinks(text: string, base: URL, links: Set<string>) {
  if (links.size <= maxLinkedArticles) return [...links];
  const dates = new Map<string, number>();
  const datePattern = /\b(?:\d{4}-\d{2}-\d{2}|(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4})\b/g;
  for (const anchor of DomUtils.getElementsByTagName("a", parseDocument(text).children)) {
    if (!anchor.attribs.href) continue;
    let url: string | undefined;
    try { url = routineSourceUrl(new URL(anchor.attribs.href, base).href); } catch { continue; }
    if (!url || !links.has(url)) continue;
    for (const container of [anchor, anchor.parent, anchor.parent?.parent]) {
      if (!container) continue;
      const card = DomUtils.filter((node) => node.type === "text", container, true, 80)
        .map(({ data }) => data).join(" ").replace(/\s+/g, " ");
      if (card.length > maxWebExcerptChars) break;
      const matches = [...new Set(card.match(datePattern))];
      if (matches.length === 0) continue;
      if (matches.length > 1) break;
      const date = Date.parse(matches[0]!);
      if (Number.isFinite(date)) dates.set(url, Math.max(date, dates.get(url) ?? 0));
      break;
    }
  }
  return [...links].sort((left, right) => (dates.get(right) ?? 0) - (dates.get(left) ?? 0)).slice(0, maxLinkedArticles);
}

function pageDetails(text: string, contentType: string, finalUrl: string, findArticles: boolean) {
  const base = new URL(finalUrl);
  const site = (url: URL) => url.hostname.replace(/^www\./, "");
  const links = new Set<string>();
  let title: string | undefined;
  let publishedAt: string | undefined;
  let updatedAt: string | undefined;
  let isArticle = false;
  const xml = /xml/i.test(contentType);
  let feedEntry = false;
  let feedLink = false;
  let inTitle = false;
  let heading = false;
  let anchor: string | undefined;
  let navigationDepth = 0;
  let structuredData: string | undefined;
  function add(href: string) {
    if (!findArticles) return;
    try {
      const target = new URL(href.trim(), base);
      const url = routineSourceUrl(target.href);
      if (url && site(target) === site(base) && target.pathname !== base.pathname) links.add(url);
    } catch {}
  }
  function date(value: unknown) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
  }
  function readStructuredDates(json: string) {
    type Metadata = { "@type"?: string | string[]; "@graph"?: Metadata[]; datePublished?: unknown; dateModified?: unknown };
    try {
      const metadata = JSON.parse(json) as Metadata | Metadata[];
      const nodes = Array.isArray(metadata) ? metadata : metadata?.["@graph"] ?? [metadata];
      for (const node of nodes) {
        const types = [node?.["@type"]].flat();
        if (!types.some((type) => typeof type === "string" && /(?:Article|BlogPosting)$/.test(type))) continue;
        isArticle = true;
        publishedAt ??= date(node.datePublished);
        updatedAt ??= date(node.dateModified);
      }
    } catch {}
  }
  const parser = new Parser({
    onopentag(name, attrs) {
      if (xml) {
        if (name === "item" || name === "entry") feedEntry = true;
        if (feedEntry && name === "link" && (!attrs.rel || attrs.rel === "alternate")) {
          if (attrs.href) add(attrs.href);
          else feedLink = true;
        }
        return;
      }
      if (name === "title") inTitle = true;
      if (name === "script" && attrs.type === "application/ld+json") structuredData = "";
      if (name === "nav" || name === "footer") navigationDepth++;
      if (name === "meta") {
        const key = (attrs.property ?? attrs.name ?? attrs.itemprop)?.toLowerCase();
        if (key === "og:title" || key === "citation_title") title = attrs.content ?? title;
        if (key === "og:type" && attrs.content === "article") isArticle = true;
        if (key === "article:published_time" || key === "datepublished" || key === "citation_publication_date" || key === "citation_date" || key === "dc.date") {
          publishedAt ??= date(attrs.content?.replaceAll("/", "-"));
        }
        if (key === "article:modified_time" || key === "datemodified") updatedAt ??= date(attrs.content);
      }
      if (name === "time" && attrs.itemprop === "datePublished") publishedAt ??= date(attrs.datetime);
      if (name === "time" && attrs.itemprop === "dateModified") updatedAt ??= date(attrs.datetime);
      if (navigationDepth) return;
      if (/^h[2-4]$/.test(name)) {
        heading = true;
        if (anchor) add(anchor);
      }
      if (name === "a" && attrs.href) {
        anchor = attrs.href;
        if (heading || /\/(?:abs|blog|posts?|articles?|research|engineering|publications?)\/[\w.-]+\/?(?:[?#].*)?$/i.test(anchor)) add(anchor);
      }
    },
    ontext(value) {
      if (inTitle && value.trim()) title ??= value.trim();
      if (feedLink && value.trim()) add(value);
      if (structuredData !== undefined) structuredData += value;
    },
    onclosetag(name) {
      if (name === "item" || name === "entry") feedEntry = false;
      if (name === "link") feedLink = false;
      if (name === "title") inTitle = false;
      if (name === "script" && structuredData !== undefined) {
        readStructuredDates(structuredData);
        structuredData = undefined;
      }
      if (name === "nav" || name === "footer") navigationDepth--;
      if (/^h[2-4]$/.test(name)) heading = false;
      if (name === "a") anchor = undefined;
    },
  }, { xmlMode: xml });
  parser.end(text);
  const candidates = isArticle || publishedAt ? [] : xml ? [...links].slice(0, maxLinkedArticles) : rankArticleLinks(text, base, links);
  return { title, publishedAt, updatedAt, links: candidates };
}

async function readWebPage(url: string, signal: AbortSignal | undefined, resolveHost: typeof resolvePublicHost,
  request: typeof readResponse, findArticles = false): Promise<{ page: WebBriefingPage; links?: string[] }> {
  const timeout = AbortSignal.timeout(deadlineMs);
  const response = await readPublicSource(url, signal ? AbortSignal.any([signal, timeout]) : timeout, resolveHost, request);
  const unavailable = (reason: WebBriefingPage["reason"]) => ({ page: { url, status: "unavailable" as const, reason } });
  if (typeof response === "string") return unavailable(response);
  if (response.status < 200 || response.status >= 300) return unavailable("unreachable");
  if (response.text === undefined || !supportedContent(response.contentType)) return unavailable("unsupported");
  const excerpt = extractExcerpt(response.text, response.contentType!);
  if (!excerpt) return unavailable("empty");
  const { links, title, publishedAt, updatedAt } = pageDetails(response.text, response.contentType!, response.finalUrl, findArticles);
  return { page: { url, status: "available", excerpt: excerpt.slice(0, maxWebExcerptChars),
    ...(response.truncated || excerpt.length > maxWebExcerptChars ? { excerptTruncated: true } : {}),
    ...(title && { title }), ...(publishedAt && { publishedAt }), ...(updatedAt && { updatedAt }),
  }, links };
}

export async function readRoutineWebSource(url: string, signal?: AbortSignal, resolveHost = resolvePublicHost,
  request = readResponse): Promise<WebBriefingSource> {
  const { page, links } = await readWebPage(url, signal, resolveHost, request, true);
  if (!links?.length) return page;
  const articles = await Promise.all(links.map(async (link) => (await readWebPage(link, signal, resolveHost, request)).page));
  return { ...page, articles };
}

function plainText(value: unknown, limit?: number) {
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
