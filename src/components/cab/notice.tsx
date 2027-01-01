import { type ReactNode, useEffect, useState } from "react";

/** Read and closed since the app was opened. After a restart a warning that still holds is told again. */
const closed = new Set<string>();

/**
 * A red notice that can be closed once it is read. A small red line stays and opens it again. `id` says what it is about:
 * a new or changed warning has another one, so it comes up by itself.
 */
export function Notice({ id, head, className, children }: { id: string; /** What the small line says. */ head: string; className: string; children: ReactNode }) {
  const [, redraw] = useState(0);
  const set = (shut: boolean) => {
    if (shut) closed.add(id);
    else closed.delete(id);
    redraw((n) => n + 1);
  };
  if (closed.has(id))
    return (
      <button type="button" className="notice-mark" onClick={() => set(false)}>
        <b>!</b>
        <span>{head}</span>
        <i>Show</i>
      </button>
    );
  return (
    <div className={`${className} notice`}>
      <button type="button" className="notice-x" aria-label="Close this notice" onClick={() => set(true)}>
        {"\u2715"}
      </button>
      {children}
    </div>
  );
}

/** Deletes on the second tap. The first one is forgotten after a few seconds. */
export function DeleteButton({ onDelete, className = "ghost", label = "Delete" }: { onDelete: () => void; className?: string; label?: string }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(t);
  }, [sure]);
  return (
    <button type="button" className={sure ? `${className} danger` : className} onClick={() => (sure ? onDelete() : setSure(true))}>
      {sure ? "Delete? Tap again" : label}
    </button>
  );
}
