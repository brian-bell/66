import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, type DocumentReader, type Harness, type Tx } from "@earendil-works/pi-durable";
import { skillCaps, type Skill, type SkillLimits } from "../../shared/contracts/skill.ts";
import { deepResearch, originalDeepResearch } from "./deep-research.ts";

const SkillIndex = defineDoc<{ ids: string[]; seeded: boolean }>({
  kind: "66.skills", scope: "session", version: 1,
  initial: () => ({ ids: [], seeded: false }), checkpointWhen: () => true,
});
const SkillRecord = defineDocFamily<{ skill: Skill | null; removedRevision?: number }, null>({
  kind: "66.skill", family: true, scope: "session", version: 1,
  initial: () => ({ skill: null }), checkpointWhen: () => true,
});

export function boundedLimits(limits: SkillLimits): SkillLimits {
  const cap = (key: keyof SkillLimits) => {
    const value = limits[key];
    return value !== undefined && Number.isSafeInteger(value) ? Math.max(1, Math.min(value, skillCaps[key])) : skillCaps[key];
  };
  return { searches: cap("searches"), pages: cap("pages"), failedReads: cap("failedReads"), turns: cap("turns"), milliseconds: cap("milliseconds") };
}

export async function saveSkill(tx: Tx, skill: Skill) {
  const index = await tx.doc(SkillIndex);
  const record = await tx.doc(SkillRecord, skill.id, null);
  if (!index.ids.includes(skill.id)) index.ids.push(skill.id);
  record.skill = { ...skill, limits: boundedLimits(skill.limits) };
}

export async function removeSkill(tx: Tx, id: string, revision: number) {
  const index = await tx.doc(SkillIndex);
  const record = await tx.doc(SkillRecord, id, null);
  record.skill = null;
  record.removedRevision = revision;
  index.ids = index.ids.filter((savedId) => savedId !== id);
}

export async function seedSkills(harness: Harness) {
  await harness.commit(async (tx) => {
    const index = await tx.doc(SkillIndex);
    if (index.seeded) {
      const saved = await readSkill(tx, deepResearch.id);
      if (saved && saved.revision === originalDeepResearch.revision && saved.status === originalDeepResearch.status &&
        saved.name === originalDeepResearch.name && saved.description === originalDeepResearch.description &&
        saved.instructions === originalDeepResearch.instructions &&
        saved.abilities.join() === originalDeepResearch.abilities.join() &&
        Object.entries(originalDeepResearch.limits).every(([key, value]) => saved.limits[key as keyof SkillLimits] === value) &&
        (saved.limits.failedReads === undefined || saved.limits.failedReads === skillCaps.failedReads)) {
        await saveSkill(tx, deepResearch);
      }
      return;
    }
    await saveSkill(tx, deepResearch);
    index.seeded = true;
  }, BACKGROUND_CONTEXT);
}

export async function readSkill(tx: Tx, id: string) {
  const record = await tx.doc(SkillRecord, id, null);
  return record.skill;
}

export async function snapshotSkill(read: DocumentReader["snapshot"], id: string) {
  return (await read(SkillRecord, id, BACKGROUND_CONTEXT))?.skill;
}

export async function listSkills(read: DocumentReader["snapshot"]) {
  const index = await read(SkillIndex, BACKGROUND_CONTEXT);
  return (await Promise.all((index?.ids ?? []).map((id) => snapshotSkill(read, id)))).flatMap((skill) => skill ?? []);
}
