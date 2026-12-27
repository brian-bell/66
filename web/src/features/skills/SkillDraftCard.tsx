import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { skillAbilityCatalog, skillCaps, skillFieldLengths, skillLimitError, skillLimitFields, skillLimitKeys,
  type SkillAbility, type SkillDraftAction, type SkillDraftCardData, type SkillDraftSave, type SkillFields } from "../../../../shared/contracts/skill.ts";
import { saveSkillDraft, skillDraftQuery, SkillDraftReload } from "../../api/skill.ts";
import "./skills.css";

const title: Record<SkillDraftAction, string> = {
  create: "New skill", update: "Change skill", disable: "Turn off skill", enable: "Turn on skill", remove: "Remove skill",
};
const savedLabel: Record<SkillDraftAction, string> = {
  create: "Saved and available in chat.", update: "Changes saved.", disable: "Turned off. 66 won’t offer it in chat.",
  enable: "Turned on. 66 can offer it in chat.", remove: "Removed from your skills.",
};
const effects = {
  disable: "66 won’t offer this skill until you turn it back on.",
  enable: "66 can offer this skill again when a request matches it.",
  remove: "66 will no longer list or offer this skill. Past chats stay as they are.",
};
const abilities = Object.keys(skillAbilityCatalog) as SkillAbility[];

function DraftForm({ data, saving, save }: { data: SkillDraftCardData; saving: boolean; save: (body: SkillDraftSave) => void }) {
  const [fields, setFields] = useState(data.fields);
  const limitGroupId = useId();
  const problems = skillLimitKeys.map((key) => skillLimitError(key, fields.limits[key] ?? skillCaps[key]));
  const valid = !problems.some(Boolean) && fields.name.trim() && fields.description.trim() && fields.instructions.trim();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (valid && !saving) save({ fields });
  }
  return <form className="skill-draft-form" onSubmit={submit}>
    <fieldset className="skill-draft-fields" disabled={saving}>
      <label>Name<input required maxLength={skillFieldLengths.name} value={fields.name}
        onChange={(event) => setFields({ ...fields, name: event.target.value })} /></label>
      <label>When to offer it<textarea required rows={2} maxLength={skillFieldLengths.description} value={fields.description}
        onChange={(event) => setFields({ ...fields, description: event.target.value })} /></label>
      <label>Instructions<textarea required rows={3} maxLength={skillFieldLengths.instructions} value={fields.instructions}
        onChange={(event) => setFields({ ...fields, instructions: event.target.value })} /></label>
    </fieldset>
    <details className="skill-draft-options">
      <summary>Abilities and limits</summary>
      <fieldset className="skill-draft-abilities" disabled={saving}>
        <legend>Abilities</legend>
        {abilities.map((ability) => <label key={ability}><input type="checkbox" checked={fields.abilities.includes(ability)} onChange={(event) => {
          setFields({ ...fields, abilities: event.target.checked ? [...fields.abilities, ability] : fields.abilities.filter((item) => item !== ability) });
        }} />{skillAbilityCatalog[ability]}</label>)}
      </fieldset>
      <fieldset className="skill-draft-limits" disabled={saving}>
        <legend>Limits per run</legend>
        {skillLimitKeys.map((key, index) => {
          const { label, unit } = skillLimitFields[key];
          const value = fields.limits[key] ?? skillCaps[key];
          const id = `${limitGroupId}-${key}`;
          return <div key={key} className="skill-draft-limit">
            <label htmlFor={id}>{label}</label>
            <input id={id} type="number" step="any" required value={Number.isNaN(value) ? "" : value / unit}
              aria-invalid={!!problems[index]} aria-describedby={problems[index] ? `${id}-error` : `${id}-max`}
              onChange={(event) => setFields({ ...fields, limits: { ...fields.limits, [key]: event.target.valueAsNumber * unit } })} />
            <small className="muted" id={`${id}-max`}>Up to {skillCaps[key] / unit}</small>
          </div>;
        })}
      </fieldset>
    </details>
    {problems.some(Boolean) && <div className="skill-draft-errors" role="alert">
      {problems.map((problem, index) => problem && <p id={`${limitGroupId}-${skillLimitKeys[index]}-error`} key={index}>{problem}</p>)}
    </div>}
    <button className="briefing-button" type="submit" disabled={!valid || saving}>{saving ? "Saving…" : "Save"}</button>
  </form>;
}

export function SkillDraftCard({ threadId, entryId }: { threadId: number; entryId: number }) {
  const query = skillDraftQuery(threadId, entryId);
  const { data, isError, isFetching, refetch } = useQuery(query);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (draft: SkillDraftSave) => saveSkillDraft(threadId, entryId, draft),
    onSuccess: (card) => client.setQueryData(query.queryKey, card),
  });
  if (!data) return isError ? <p role="alert">Couldn’t load this skill draft. <button type="button" className="routine-secondary"
    onClick={() => void refetch()}>Try again</button></p> : <p role="status" className="muted">Loading skill draft…</p>;

  const conflict = save.error instanceof SkillDraftReload ? save.error : undefined;
  const action = data.action;
  return <section className="skill-card skill-draft-card" aria-label="Skill draft">
    <h3>{data.state === "saved" ? data.saved.name : title[action]}</h3>
    {data.state === "saved" ? <p role="status">{savedLabel[action]}</p>
      : conflict ? <>
        <p role="alert">{conflict.message}</p>
        <button type="button" className="routine-secondary" disabled={isFetching} onClick={() => {
          void refetch().then((result) => { if (!result.isError) save.reset(); });
        }}>{isFetching ? "Reloading…" : "Reload draft"}</button>
        {isError && <p role="alert">Couldn’t reload the draft. Try again.</p>}
      </> : data.state === "stale" ? <p role="status">This draft is out of date. Ask 66 for a fresh draft to change the skill.</p>
      : <>
        {action === "create" || action === "update" ? <DraftForm data={data} saving={save.isPending} save={save.mutate} />
          : <>
            <p><strong>{data.fields.name}</strong></p>
            <p>{effects[action]}</p>
            <button className="briefing-button" type="button" disabled={save.isPending} onClick={() => save.mutate({})}>
              {save.isPending ? "Saving…" : "Save"}
            </button>
          </>}
        {save.isError && <p role="alert">{save.error.message}</p>}
      </>}
  </section>;
}
