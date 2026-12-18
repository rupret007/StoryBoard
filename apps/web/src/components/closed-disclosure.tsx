"use client";

import { useEffect, useId, useState, type ReactNode } from "react";

/** Closed-by-default section toggle. A real button so keyboard and button selectors can open it. */
export function ClosedDisclosure({
  title,
  children,
  testId,
  className = "",
  panelClassName = "",
  buttonClassName = "text-[var(--text-primary)]",
  openEvent
}: {
  title: string;
  children: ReactNode;
  testId?: string;
  className?: string;
  panelClassName?: string;
  buttonClassName?: string;
  /** Opens the section and focuses the command field when this window event fires. */
  openEvent?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  useEffect(() => {
    if (!openEvent) return;
    const openPanel = () => {
      setOpen(true);
      window.setTimeout(() => document.getElementById("sb-command")?.focus(), 0);
    };
    window.addEventListener(openEvent, openPanel);
    return () => window.removeEventListener(openEvent, openPanel);
  }, [openEvent]);
  return (
    <section {...(testId ? { "data-testid": testId } : {})} className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        className={`flex min-h-11 w-full items-center text-left text-sm font-semibold ${buttonClassName}`}
        onClick={() => setOpen((current) => !current)}
      >
        {title}
      </button>
      <div id={panelId} hidden={!open} className={panelClassName}>
        {open ? children : null}
      </div>
    </section>
  );
}
