import type { WebBriefingSource, WebSourceStatus } from "../shared/contracts/routine-web.ts";
import { openBraveSearch, readWebPage, type SearchWeb } from "./public-web.ts";

export type RoutineWeb = {
  search?: SearchWeb;
  verify: (source: string) => Promise<WebSourceStatus>;
};

export async function verifyRoutineWebSource(source: string, resolveHost?: Parameters<typeof readWebPage>[2],
  request?: Parameters<typeof readWebPage>[3]): Promise<WebSourceStatus> {
  const { page: result } = await readWebPage(source, undefined, resolveHost, request);
  return result.status === "available" ? "readable" : result.reason ?? "unreachable";
}

export async function readRoutineWebSource(url: string, signal?: AbortSignal, resolveHost?: Parameters<typeof readWebPage>[2],
  request?: Parameters<typeof readWebPage>[3]): Promise<WebBriefingSource> {
  const { page, links } = await readWebPage(url, signal, resolveHost, request, true);
  if (!links?.length) return page;
  const articles = await Promise.all(links.map(async (link) => (await readWebPage(link, signal, resolveHost, request)).page));
  return { ...page, articles };
}

export function openRoutineWeb(apiKey?: string, fetchSearch = globalThis.fetch): RoutineWeb {
  return { verify: verifyRoutineWebSource, search: openBraveSearch(apiKey, fetchSearch) };
}
