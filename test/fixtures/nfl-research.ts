import { readFileSync } from "node:fs";
import type { SkillWeb } from "../../src/skills/abilities.ts";
import { readWebPage } from "../../src/public-web.ts";

export const nflQuestion = "use the deep research skill to find the top QBs, WRs, and RBs in the NFL this season";
export const nflClock = "2026-12-28T02:30:00Z";
export const nflPlan = { scope: "2026 NFL regular season, ranked by season yards as of December 27, 2026", parts: ["Quarterbacks", "Wide receivers", "Running backs"] };
export const stalePages = ["passing", "receiving", "rushing"].map((part) => `2025-${part}`);
export const firstPages = ["nfl-passing", "espn-passing", "nfl-receiving", "espn-receiving", "nfl-rushing"];
export const replacement = "espn-rushing";
export const nflPages = JSON.parse(readFileSync(new URL("./nfl-research-pages.json", import.meta.url), "utf8")) as
  Record<string, { url: string; title?: string; excerpt: string }>;
export const refusedPages = ["passing", "receiving", "rushing", "leaders"].map((part) =>
  `https://www.pro-football-reference.com/years/2025/${part}.htm`).concat("https://apnews.com/article/nfl-all-pro-2025-76fbd57c87e524c320e1194d860b61b3");

export const nflRead: NonNullable<SkillWeb["read"]> = async (url, signal) => {
  const entry = Object.values(nflPages).find((page) => page.url === url);
  if (entry) return { ...entry, status: "available" };
  if (refusedPages.includes(url)) {
    const { page, httpStatus, finalUrl } = await readWebPage(url, signal, async () => ["185.199.108.133"], async () => ({ status: 403 }));
    return { ...page, httpStatus, finalUrl };
  }
  throw new Error("Unrecorded NFL page");
};

export const nflLeaders: [string, string, string][][] = [
  [["Jordan Love", "4,147", "31"], ["Joe Burrow", "4,133", "36"], ["Kirk Cousins", "4,109", "28"]],
  [["Jaxon Smith-Njigba", "1,734", "16"], ["CeeDee Lamb", "1,362", "10"], ["Ja’Marr Chase", "1,327", "9"]],
  [["James Cook", "1,497", "13"], ["Jahmyr Gibbs", "1,470", "19"], ["Chuba Hubbard", "1,354", "17"]],
];

export function nflExtract(excerpt: string) {
  const key = Object.keys(nflPages).find((key) => nflPages[key]?.excerpt === excerpt);
  const index = ["passing", "receiving", "rushing"].indexOf(key?.split("-")[1] ?? "");
  if (key?.startsWith("2025-")) return JSON.stringify({ inScope: "no", parts: [], findings: [] });
  const part = nflPlan.parts[index];
  return JSON.stringify({ inScope: "yes", parts: [part], findings: nflLeaders[index]!.map(([name, yards, touchdowns], rank) => {
    const label = name.replace("Ja’Marr", "Ja ' Marr");
    const start = excerpt.indexOf(label);
    const espn = key?.startsWith("espn-");
    const passage = excerpt.slice(espn ? start - 2 : start).split(" ").slice(0, espn ? 5 : 13).join(" ");
    const text = espn ? `${name} ranks ${rank + 1} in the ${key!.split("-")[1]} table.`
      : `${name} recorded ${yards} yards and ${touchdowns} touchdowns.`;
    return { part, text, passage };
  }) });
}

function cite(number: number, key: string) { return `[${number}](${nflPages[key]!.url})`; }

export const nflReport = `${nflPlan.scope}.

Jordan Love leads quarterbacks by 14 passing yards over Joe Burrow. ${cite(1, "nfl-passing")} Jaxon Smith-Njigba leads receivers by 372 yards. ${cite(3, "nfl-receiving")} James Cook leads Jahmyr Gibbs by 27 rushing yards. ${cite(5, "nfl-rushing")}

${nflPlan.parts.map((part, index) => `### ${part}\n\nRanked by ${["passing", "receiving", "rushing"][index]} yards.\n\n| Player | Yards | TD | Sources |\n| --- | ---: | ---: | --- |\n${nflLeaders[index]!.map((row) => `| ${row.join(" | ")} | ${cite(index * 2 + 1, firstPages[index * 2]!)} ${cite(index * 2 + 2, index === 2 ? replacement : firstPages[index * 2 + 1]!)} |`).join("\n")}`).join("\n\n")}

### Gaps and limits

“Top” means yards, not an expert ranking. The receiving tables don’t label positions; tight ends were excluded based on position knowledge. Totals may not include all games played December 27.`;
