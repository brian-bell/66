import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { SKIP, visit } from "unist-util-visit";
import { routineSourceUrl } from "../../shared/contracts/routine-web.ts";
import type { SkillReport, SkillSource, UnreadSkillPage } from "../../shared/contracts/skill.ts";

const markdown = unified().use(remarkParse).use(remarkGfm);

export function citedReport(text: string, sources: SkillSource[], unread: UnreadSkillPage[], partial: boolean): SkillReport {
  const byUrl = new Map(sources.map((source) => [source.url, source]));
  const tree = markdown.parse(text);
  const definitions = new Map<string, string>();
  visit(tree, "definition", ({ identifier, url }) => { if (!definitions.has(identifier)) definitions.set(identifier, url); });
  const edits: { start: number; end: number; text: string }[] = [];
  visit(tree, (node) => {
    if (!["link", "linkReference", "image", "imageReference", "definition", "html"].includes(node.type)) return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return SKIP;
    let replacement = "";
    if (node.type === "link" || node.type === "linkReference") {
      const target = node.type === "link" ? node.url : definitions.get(node.identifier);
      const source = byUrl.get(routineSourceUrl(target) ?? "");
      if (source) replacement = `[${source.number}](<${source.url}>)`;
      else {
        const label: string[] = [];
        visit(node, (child) => { if (child.type === "text" || child.type === "inlineCode") label.push(child.value); });
        replacement = label.join("").replace(/^\s*\[?\d+\]?\s*$/, "").replace(/(?:\w+:\/\/|mailto:|www\.)\S+/gi, "")
          .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "").replace(/[\\`*_{}\[\]<>]/g, "\\$&");
      }
    }
    edits.push({ start, end, text: replacement });
    return SKIP;
  });
  let filtered = text;
  for (const edit of edits.reverse()) filtered = filtered.slice(0, edit.start) + edit.text + filtered.slice(edit.end);
  filtered = filtered.trim();
  const parsed = markdown.parse(filtered);
  const first = parsed.children.find((node) => node.type === "paragraph");
  const preview: string[] = [];
  if (first) visit(first, (node) => {
    if (node.type === "link") return SKIP;
    if (node.type === "text" || node.type === "inlineCode") preview.push(node.value);
  });
  return { markdown: filtered, summary: preview.join("").trim() || "Open the report to see the findings.", sources, unread, partial };
}
