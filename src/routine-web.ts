import { Resolver } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { routineSourceUrl, type WebSourceStatus } from "../shared/contracts/routine-web.ts";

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

function readResponse(url: URL, address: string, signal: AbortSignal) {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const family = isIP(address);
  return new Promise<{ status: number; location?: string }>((resolve, reject) => {
    const outgoing = request(url, {
      agent: false, signal, family,
      lookup: (_name, options, callback) => {
        if (options.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      },
      headers: { Range: "bytes=0-1023", "User-Agent": "66 routine source verification" },
    }, (incoming) => {
      resolve({ status: incoming.statusCode ?? 0, location: incoming.headers.location });
      incoming.destroy();
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

export async function verifyRoutineWebSource(source: string, resolveHost = resolvePublicHost,
  request = readResponse): Promise<WebSourceStatus> {
  const signal = AbortSignal.timeout(deadlineMs);
  let current = source;
  try {
    for (let redirects = 0; redirects <= 4; redirects++) {
      const safe = routineSourceUrl(current);
      if (!safe) return "blocked";
      const url = new URL(safe);
      const addresses = await resolveHost(url.hostname, signal);
      if (addresses.some((address) => !isPublicSourceAddress(address))) return "blocked";
      if (!addresses[0]) return "unreachable";
      const { status, location } = await request(url, addresses[0], signal);
      if (status >= 200 && status < 300) return "reachable";
      if (!location || !redirectStatus.has(status)) return "unreachable";
      current = new URL(location, safe).href;
    }
  } catch {
    return "unreachable";
  }
  return "unreachable";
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
