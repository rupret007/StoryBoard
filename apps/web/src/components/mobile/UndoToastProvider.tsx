"use client";

import { useEffect, type CSSProperties, type ReactNode } from "react";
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
  now?: () => number;
};

type PendingUndo = {
  options: ShowUndoToastOptions;
  clock: UndoClock | undefined;
  /** Undo time still owed. It only runs down while the toast is on a visible page. */
  remaining: number;
  startedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  toastId: string | number | null;
  /** Turned off when this toast is hidden, so Sonner's late callbacks for it cannot settle the change. */
  live: { current: boolean } | null;
};

/** Changes still inside their Undo window, including ones held back while Stage Mode is on screen. */
const pending = new Set<PendingUndo>();
let stageToastSuppressed = false;
let pageHidden = false;

function stageToastsBlocked() {
  if (stageToastSuppressed) return true;
  return typeof document !== "undefined" && document.querySelector("[data-stage-view]") != null;
}

const timers = (entry: PendingUndo): UndoClock => entry.clock ?? globalThis;

function clockNow(entry: PendingUndo) {
  return entry.clock?.now?.() ?? Date.now();
}

function startTimer(entry: PendingUndo) {
  if (entry.timer !== null || pageHidden) return;
  entry.startedAt = clockNow(entry);
  entry.timer = timers(entry).setTimeout(() => settle(entry, "commit", true), entry.remaining);
}

function pauseTimer(entry: PendingUndo) {
  if (entry.timer === null) return;
  timers(entry).clearTimeout(entry.timer);
  entry.timer = null;
  entry.remaining = Math.max(0, entry.remaining - (clockNow(entry) - entry.startedAt));
}

function hide(entry: PendingUndo, dismissToast: boolean) {
  pauseTimer(entry);
  if (entry.live) entry.live.current = false;
  entry.live = null;
  const id = entry.toastId;
  entry.toastId = null;
  if (dismissToast && id !== null) toast.dismiss(id);
}

function settle(entry: PendingUndo, outcome: "undo" | "commit", dismissToast: boolean) {
  if (!pending.delete(entry)) return;
  // A committed change must not leave an Undo button on screen that can no longer undo it.
  hide(entry, dismissToast);
  if (outcome === "undo") entry.options.onUndo();
  else entry.options.onCommit?.();
}

function present(entry: PendingUndo) {
  const live = { current: true };
  entry.live = live;
  entry.remaining = UNDO_TOAST_MS;
  startTimer(entry);
  // Sonner removes its own toast after these callbacks run.
  const fromToast = (outcome: "undo" | "commit") => () => {
    if (live.current) settle(entry, outcome, false);
  };
  entry.toastId = toast(entry.options.message, {
    duration: UNDO_TOAST_MS,
    testId: "undo-toast",
    actionButtonStyle: undoButtonStyle,
    ...(entry.options.description ? { description: entry.options.description } : {}),
    action: { label: "Undo", onClick: fromToast("undo") },
    onDismiss: fromToast("commit"),
    onAutoClose: fromToast("commit")
  });
  return entry.toastId;
}

/**
 * Hide Undo toasts while Stage Mode is on screen without saving or undoing them.
 * When Stage Mode closes, each held change comes back with a full Undo window.
 * Returns whether Stage Mode is on screen.
 */
export function syncStageToastSuppression(
  root: { querySelector(selector: string): unknown } | null,
  dismissOthers: () => void = () => toast.dismiss()
) {
  const active = root?.querySelector("[data-stage-view]") != null;
  const entered = active && !stageToastSuppressed;
  stageToastSuppressed = active;
  pending.forEach((entry) => {
    if (active && entry.live) hide(entry, true);
    else if (!active && !entry.live) present(entry);
  });
  if (entered) dismissOthers();
  return active;
}

/** The Undo window only counts down while the page is visible, like the toast's own timer. */
export function syncUndoToastVisibility(hidden: boolean) {
  pageHidden = hidden;
  pending.forEach((entry) => {
    if (!entry.live) return;
    if (hidden) pauseTimer(entry);
    else startTimer(entry);
  });
}

function UndoToastLifecycle() {
  useEffect(() => {
    const syncStage = () => syncStageToastSuppression(document);
    const syncVisibility = () => syncUndoToastVisibility(document.visibilityState === "hidden");
    syncVisibility();
    syncStage();
    const observer = new MutationObserver(syncStage);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", syncVisibility);
      stageToastSuppressed = false;
      pageHidden = false;
    };
  }, []);
  return null;
}

/**
 * Undo a pending change from a control other than its toast. A modal sheet
 * turns off pointer events outside itself, so a toast under it cannot be tapped.
 */
export function undoPendingChange(options: ShowUndoToastOptions) {
  pending.forEach((entry) => {
    if (entry.options === options) settle(entry, "undo", true);
  });
}

/**
 * Show a dark bottom toast with an Undo action.
 * Swipe-away or the 5 second timer commits. Undo reverts and skips the commit.
 * While Stage Mode (`[data-stage-view]`) is on screen the change waits, neither
 * saved nor undone, and its toast returns with a full window when Stage Mode closes.
 * Returns the Sonner toast id, or null while Stage Mode holds the toast back.
 */
export function showUndoToast(options: ShowUndoToastOptions, clock?: UndoClock) {
  const entry: PendingUndo = {
    options,
    clock,
    remaining: UNDO_TOAST_MS,
    startedAt: 0,
    timer: null,
    toastId: null,
    live: null
  };
  pending.add(entry);
  if (stageToastsBlocked()) return null;
  return present(entry);
}

export function UndoToastProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <UndoToastLifecycle />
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
