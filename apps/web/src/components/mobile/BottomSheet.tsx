"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Drawer } from "vaul";

const closeButtonClass = "inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-[var(--text-primary)]";
const titleClass = "text-base font-semibold text-[var(--text-primary)]";
const descriptionClass = "mt-1 text-sm text-[var(--text-secondary)]";

function usePhoneSheet() {
  const [phone, setPhone] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(not (min-width: 64rem))");
    const apply = () => setPhone(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  return phone;
}

export function BottomSheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  presentation = "auto"
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
  /** Phone uses the swipe drawer. Desktop uses a centered dialog. */
  presentation?: "auto" | "phone" | "desktop";
}) {
  const autoPhone = usePhoneSheet();
  const phone = presentation === "desktop" ? false : presentation === "phone" ? true : autoPhone;
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const ignoreClose = useRef(false);

  useEffect(() => {
    if (phone || !open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (!dialog.open) return;
      ignoreClose.current = true;
      dialog.close();
      ignoreClose.current = false;
    };
  }, [open, phone]);

  if (!open) return null;

  const header = (
    <div className="flex items-start justify-between gap-3 px-4 pb-2">
      <div className="min-w-0">
        {phone ? (
          <Drawer.Title id={titleId} className={titleClass}>{title}</Drawer.Title>
        ) : (
          <h2 id={titleId} className={titleClass}>{title}</h2>
        )}
        {phone ? (
          <Drawer.Description id={descriptionId} className={descriptionClass}>{description}</Drawer.Description>
        ) : (
          <p id={descriptionId} className={descriptionClass}>{description}</p>
        )}
      </div>
      <button type="button" className={closeButtonClass} aria-label="Close" onClick={() => onOpenChange(false)}>
        <X className="h-5 w-5" aria-hidden />
      </button>
    </div>
  );
  const body = <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-4">{children}</div>;

  if (phone) {
    return (
      <Drawer.Root open={open} onOpenChange={onOpenChange} shouldScaleBackground={false} direction="bottom">
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-40 bg-black/65" />
          <Drawer.Content
            data-testid="bottom-sheet"
            data-presentation="phone"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            className="fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col rounded-t-[var(--radius-xl)] border border-[var(--border-strong)] bg-[var(--surface-1)] pb-[max(1rem,env(safe-area-inset-bottom))] text-[var(--text-primary)] shadow-[var(--shadow-md)]"
          >
            <Drawer.Handle
              data-testid="bottom-sheet-handle"
              aria-hidden
              className="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-[var(--text-muted)]"
            />
            {header}
            {body}
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    );
  }

  return (
    <dialog
      ref={dialogRef}
      data-testid="bottom-sheet"
      data-presentation="desktop"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="m-auto max-h-[min(85dvh,40rem)] w-[min(32rem,calc(100vw-1.5rem))] overflow-hidden rounded-[var(--radius-xl)] border border-[var(--border-strong)] bg-[var(--surface-1)] p-0 text-[var(--text-primary)] shadow-[var(--shadow-md)] backdrop:bg-black/65"
      onClick={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false);
      }}
      onCancel={(event) => {
        event.preventDefault();
        onOpenChange(false);
      }}
      onClose={() => {
        if (ignoreClose.current) return;
        onOpenChange(false);
      }}
    >
      <div className="flex max-h-[min(85dvh,40rem)] flex-col pt-4">
        {header}
        {body}
      </div>
    </dialog>
  );
}
