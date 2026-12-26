import { ChevronDown, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function BriefingSource({ icon: Icon, name, status, children }: {
  icon: LucideIcon;
  name: string;
  status: string;
  children: ReactNode;
}) {
  return (
    <details className="briefing-source">
      <summary>
        <span className="source-icon" aria-hidden="true"><Icon /></span>
        <span className="source-name">{name}</span>
        <span className="muted source-status">{status}</span>
        <ChevronDown className="disclosure-chevron" aria-hidden="true" />
      </summary>
      <div className="source-body">{children}</div>
    </details>
  );
}
