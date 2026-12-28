import type { SkillFields } from "../../shared/contracts/skill.ts";
import { releasesUrl } from "./research.ts";

export const makeNodeSkill = "Make a skill that summarizes breaking changes in Node.js releases.";
export const nodeSkill = {
  name: "Node.js release changes",
  description: "When I ask about breaking changes in a Node.js release.",
  instructions: "Read the official Node.js release notes and separate removals from deprecations. Link to the release notes.",
  abilities: ["read_page"],
} satisfies Omit<SkillFields, "limits">;
export const nodeSkillName = "Node.js release highlights";
export const matchNodeSkill = "Summarize breaking changes in the Node.js 24 release.";
export const disableResearch = "Turn off Deep research.";
export const enableResearch = "Turn Deep research back on.";
export const changeResearch = "Change Deep research to look at no more than five pages.";
export const removeResearch = "Remove Deep research from my skills.";

export function skillDraftCall(question: unknown, system: string) {
  if (question === makeNodeSkill) return { name: "draft_skill", args: { action: "create", changes: nodeSkill } };
  if (question === changeResearch) return { name: "draft_skill", args: { action: "update", skillId: "deep-research", changes: { limits: { pages: 5 } } } };
  if (question === disableResearch || question === enableResearch || question === removeResearch) {
    const action = question === disableResearch ? "disable" : question === enableResearch ? "enable" : "remove";
    return { name: "draft_skill", args: { action, skillId: "deep-research" } };
  }
  if (question === matchNodeSkill) {
    const listing = system.split("\n").find((line) => line.startsWith('[{"id":'));
    const skills = listing && JSON.parse(listing) as { id: string; name: string }[];
    const skill = skills && skills.find(({ name }) => name === nodeSkillName);
    if (skill) return { name: "run_skill", args: { skillId: skill.id, brief: question, queries: [], urls: [releasesUrl] } };
  }
}
