import { briefingSourceIds, type BriefingSourceId } from "../../../../shared/contracts/routine.ts";

export const weekdayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const routineSourceNames: Record<BriefingSourceId, string> = { calendar: "Calendar", gmail: "Gmail", github: "GitHub" };

function updateSelection<T>(selected: T[], item: T, checked: boolean) {
  return checked ? [...selected, item] : selected.filter((value) => value !== item);
}

export function WeekdayCheckboxes({ selected, onChange }: { selected: number[]; onChange: (days: number[]) => void }) {
  return <div className="routine-days">
    {weekdayNames.map((name, index) => {
      const day = index + 1;
      return <label key={day}>
        <input type="checkbox" aria-label={name} checked={selected.includes(day)}
          onChange={(event) => onChange(updateSelection(selected, day, event.target.checked).sort((a, b) => a - b))} />
        <span aria-hidden="true">{name.slice(0, 3)}</span>
      </label>;
    })}
  </div>;
}

export function SourceCheckboxes({ selected, onChange }: {
  selected: BriefingSourceId[];
  onChange: (sources: BriefingSourceId[]) => void;
}) {
  return <div className="routine-days">
    {briefingSourceIds.map((source) => <label key={source}>
      <input type="checkbox" checked={selected.includes(source)}
        onChange={(event) => onChange(updateSelection(selected, source, event.target.checked))} />
      {routineSourceNames[source]}
    </label>)}
  </div>;
}
