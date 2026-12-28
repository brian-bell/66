import { useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function Dialog({ id, title, className = "", onClose, children }: {
  id: string;
  title: string;
  className?: string;
  children: ReactNode;
  onClose?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  return (
    <dialog
      id={id}
      onClose={onClose}
      ref={dialog}
      className={className}
      aria-labelledby={`${id}-title`}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
    >
      <div className="dialog-content">
        <div className="dialog-heading">
          <h2 id={`${id}-title`}>{title}</h2>
          <form method="dialog">
            <button className="icon-button" aria-label={`Close ${title.toLowerCase()}`}><X /></button>
          </form>
        </div>
        {children}
      </div>
    </dialog>
  );
}
