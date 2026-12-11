"use client";

import type { CSSProperties, ReactNode } from "react";
import { Toaster, toast } from "sonner";

export const UNDO_TOAST_MS = 5000;

const undoButtonStyle: CSSProperties = {
  minHeight: 44,
  minWidth: 44,
  background: "var(--accent)",
  color: "var(--on-accent)",
  fontWeight: 600,
  borderRadius: 8
};

const toastStyle: CSSProperties = {
  background: "var(--surface-1)",
  color: "var(--text-primary)",
  border: "1px solid var(--border-strong)"
};

export type ShowUndoToastOptions = {
  message: string;
  description?: string;
  /** Revert the optimistic change and cancel the pending commit. */
  onUndo: () => void;
  /** Run only if Undo was not used before the 5 second window ends. */
  onCommit?: () => void;
};

type UndoClock = {
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
};

/**
 * Show a dark bottom toast with an Undo action.
 * Swipe-away or the 5 second timer commits. Undo reverts and skips the commit.
 * Returns the Sonner toast id.
 */
export function showUndoToast(options: ShowUndoToastOptions, clock?: UndoClock) {
  const timers = clock ?? {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis)
  };
  let settled: "pending" | "undo" | "commit" = "pending";
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer === null) return;
    timers.clearTimeout(timer);
    timer = null;
  };
  const commit = () => {
    if (settled !== "pending") return;
    settled = "commit";
    clearTimer();
    options.onCommit?.();
  };
  const undo = () => {
    if (settled !== "pending") return;
    settled = "undo";
    clearTimer();
    options.onUndo();
  };

  timer = timers.setTimeout(commit, UNDO_TOAST_MS);
  return toast(options.message, {
    duration: UNDO_TOAST_MS,
    testId: "undo-toast",
    actionButtonStyle: undoButtonStyle,
    ...(options.description ? { description: options.description } : {}),
    action: { label: "Undo", onClick: undo },
    onDismiss: () => {
      commit();
    }
  });
}

export function UndoToastProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Toaster
        theme="dark"
        position="bottom-center"
        duration={UNDO_TOAST_MS}
        offset={{ bottom: "1.25rem" }}
        mobileOffset={{ bottom: 24 }}
        toastOptions={{
          duration: UNDO_TOAST_MS,
          style: toastStyle,
          actionButtonStyle: undoButtonStyle
        }}
      />
    </>
  );
}
