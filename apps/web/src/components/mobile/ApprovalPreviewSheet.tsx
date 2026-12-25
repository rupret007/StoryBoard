"use client";

import { quickApprovalView } from "@storyboard/shared";
import Link from "next/link";
import { GuardrailBadge, GuardrailBand, GuardrailResult } from "../approval-card/guardrail-badge";
import { useCallback, useEffect, useState } from "react";
import { waitingForAdminText } from "@/lib/admin-approvals";
import { scopedApiFetch } from "@/lib/api";
import type { ApprovalWorkQueue } from "@/lib/types";
import { OPEN_APPROVAL_PREVIEW_EVENT } from "./command-palette-items";
import { BottomSheet } from "./BottomSheet";
import { showUndoToast, undoPendingChange, type ShowUndoToastOptions } from "./UndoToastProvider";

type LocalAction = "defer" | "archive";
type PendingChange = { action: LocalAction; change: ShowUndoToastOptions };

const actionCopy: Record<LocalAction, string> = {
  defer: "Deferred",
  archive: "Archived"
};

type FollowUpReview = {
  revision: number;
  message: { approvalId: string | null; to: string; subject: string; body: string };
  sendOnExecution: boolean;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
};

export function ApprovalPreviewSheet({ artistId, followUp }: {
  artistId: string | null;
  followUp?: FollowUpReview;
}) {
  const [check, setCheck] = useState<{ artistId: string | null; id: string; revision: number; blocked: boolean }>();
  const publish = useCallback((id: string, revision: number, blocked: boolean) => setCheck({ artistId, id, revision, blocked }), [artistId]);
  const [open, setOpen] = useState(false);
  const [queue, setQueue] = useState<ApprovalWorkQueue | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<Record<string, PendingChange>>({});
  const [hidden, setHidden] = useState<Record<string, LocalAction>>({});

  useEffect(() => {
    if (followUp) return;
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_APPROVAL_PREVIEW_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_APPROVAL_PREVIEW_EVENT, onOpen);
  }, [followUp]);

  useEffect(() => {
    if (!open) return;
    if (!artistId) {
      setQueue(null);
      setLoadError("Choose a band before previewing drafts.");
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    scopedApiFetch(artistId)<ApprovalWorkQueue>("/approvals/work-queue", { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        setQueue(next);
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setQueue(null);
        setLoadError("Drafts could not be loaded. Nothing was sent.");
        setLoading(false);
      });
    return () => controller.abort();
  }, [open, artistId]);

  function stage(id: string, title: string, action: LocalAction) {
    if (pending[id] || hidden[id]) return;
    const settle = () => {
      setPending((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    };
    const change: ShowUndoToastOptions = {
      message: `${actionCopy[action]}: ${title}`,
      description: "Nothing is sent and no decision is recorded.",
      onUndo: settle,
      onCommit: () => {
        settle();
        setHidden((current) => ({ ...current, [id]: action }));
      }
    };
    setPending((current) => ({ ...current, [id]: { action, change } }));
    showUndoToast(change);
  }

  if (followUp) {
    const { message, busy, onClose, onConfirm, error } = followUp;
    return (
      <BottomSheet open onOpenChange={(next) => { if (!next && !busy) onClose(); }}
        title="Approval preview" description="Review Duder’s follow-up. Approval alone sends nothing.">
        <div className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]" data-testid="approval-preview-sheet">
          <p className="text-[var(--text-secondary)]">To {message.to}</p>
          <p className="font-semibold">{message.subject}</p>
          <p className="whitespace-pre-wrap leading-relaxed">{message.body}</p>
          <p className="text-[var(--text-secondary)]">{followUp.sendOnExecution
            ? "Sending requires a separate action in Approvals."
            : "Creating the Gmail draft is a separate step in Approvals."}</p>
          {message.approvalId && <GuardrailBand.Provider value={artistId}><GuardrailResult.Provider value={publish}>
            <GuardrailBadge id={message.approvalId} />
          </GuardrailResult.Provider></GuardrailBand.Provider>}
          {error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
          <button type="button" className="sb-btn-primary w-full" disabled={busy || !artistId || check?.artistId !== artistId || check.id !== message.approvalId || check.revision !== followUp.revision || check.blocked} onClick={onConfirm}>
            {busy ? "Approving…" : "Confirm approval"}
          </button>
        </div>
      </BottomSheet>
    );
  }

  const cards = (queue?.pendingDecision ?? []).filter((item) => !hidden[item.id]);
  const forAdmin = waitingForAdminText(queue?.waitingForAdmin);

  return (
    <BottomSheet
      open={open}
      onOpenChange={setOpen}
      title="Approval preview"
      description="Read drafts and hide them on this phone. Nothing is sent and no decision is recorded."
    >
      <div className="min-w-0 space-y-3" data-testid="approval-preview-sheet">
        {loading ? <p className="text-sm text-[var(--text-secondary)]">Loading drafts…</p> : null}
        {loadError ? <p role="alert" className="text-sm text-amber-100">{loadError}</p> : null}
        {!loading && !loadError && cards.length === 0 ? (
          <p className="text-sm text-[var(--text-secondary)]">Nothing waiting on you.</p>
        ) : null}
        {!loading && !loadError && forAdmin ? <p className="text-sm text-[var(--text-secondary)]">{forAdmin}</p> : null}
        {queue && !queue.capabilities.canDecide && !forAdmin ? (
          <p className="text-sm text-[var(--text-secondary)]">You can read these drafts. A member or owner can approve them. Hiding one here does not approve it.</p>
        ) : null}
        <ol className="space-y-3">
          {cards.map((item) => {
            const view = quickApprovalView(item);
            const waiting = pending[item.id];
            return (
              <li key={item.id} className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">{view.kind}</p>
                <p className="mt-1 font-semibold [overflow-wrap:anywhere]">{view.title}</p>
                {view.subject ? <p className="mt-1 text-sm [overflow-wrap:anywhere]">{view.subject}</p> : null}
                {view.excerpt ? <p className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{view.excerpt}</p> : null}
                {waiting ? (
                  <div className="mt-3 flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <p role="status" className="min-w-0 flex-1 text-sm font-semibold">
                      {actionCopy[waiting.action]}. Use Undo within 5 seconds to cancel. Nothing is sent.
                    </p>
                    <button type="button" className="sb-btn-secondary min-h-11 min-w-11" onClick={() => undoPendingChange(waiting.change)}>
                      Undo
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button type="button" className="sb-btn-secondary min-h-11" onClick={() => stage(item.id, view.title, "defer")}>
                      Defer
                    </button>
                    <button type="button" className="sb-btn-secondary min-h-11" onClick={() => stage(item.id, view.title, "archive")}>
                      Archive
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        <Link href="/approvals" className="sb-btn-secondary min-h-11 w-full" onClick={() => setOpen(false)}>
          Open Approvals
        </Link>
      </div>
    </BottomSheet>
  );
}
