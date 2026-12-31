import type { ReactNode } from "react";

export function EditorConflict({ message, children, disabled, resolve }: {
  message: string;
  children?: ReactNode;
  disabled?: boolean;
  resolve: (keepMine: boolean) => void;
}) {
  return <section>
    <p role="alert">{message}</p>
    {children}
    <div className="routine-actions">
      <button type="button" className="routine-secondary" disabled={disabled} onClick={() => resolve(false)}>Load the saved copy</button>
      <button type="button" className="routine-secondary" disabled={disabled} onClick={() => resolve(true)}>Keep mine</button>
    </div>
  </section>;
}
