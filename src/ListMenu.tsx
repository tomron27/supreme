import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export function ListMenu({ label, icon, children, className = '' }: {
  label: string; icon: ReactNode; children: ReactNode; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !root.current?.contains(document.activeElement)) return;
      event.preventDefault(); setOpen(false); trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return <div ref={root} className={`list-menu ${className}`} data-row-control>
    <button ref={trigger} className="list-menu-trigger quiet" type="button" aria-label={label}
      aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>{icon}</button>
    <div id={panelId} className="list-menu-panel" hidden={!open} onClick={event => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      if (!button || button.disabled) return;
      if (document.activeElement === button || document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
      setOpen(false);
    }}>{children}</div>
  </div>;
}
