"use client";

import { reviewedAction } from "@/lib/approval-review";

import { operatorActionErrorMessage, describeTaskDueDate, outboundEmailBatchPayloadSchema } from "@storyboard/shared";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApprovalPreviewSheet } from "@/components/mobile/ApprovalPreviewSheet";
import { scopedApiFetch } from "@/lib/api";
import type { ApprovalRequest } from "@/lib/types";

export type TodayDraft = {
  recipientId: string;
  campaignId: string;
  prospectName: string;
  followUpDueAt: string | null;
  preview: { to: string; subject: string; body: string; approvalId: string | null };
};

type Review = {
  approval: ApprovalRequest;
  id: string;
  message: TodayDraft["preview"];
  sendOnExecution: boolean;
};

export function FollowUpQueue({ artistId, canManage, rows, hasPaused }: {
  artistId: string;
  canManage: boolean;
  rows: TodayDraft[];
  hasPaused: boolean;
}) {
  const router = useRouter();
  const api = scopedApiFetch(artistId);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approved, setApproved] = useState<string[]>([]);

  async function open(row: TodayDraft) {
    if (!canManage || busy) return;
    setBusy(row.recipientId);
    setError(null);
    try {
      // Re-read a saved draft or prepare only the selected recipient. The sheet
      // always shows the persisted message, even if the template just changed.
      const id = row.preview.approvalId;
      const approval = id
        ? await api<ApprovalRequest>(`/approvals/${encodeURIComponent(id)}`)
        : (await api<{ approvals: { approval: ApprovalRequest }[] }>("/booking-campaigns/follow-ups/prepare", {
            method: "POST", json: { campaignId: row.campaignId, recipientIds: [row.recipientId] }
          })).approvals[0]?.approval;
      const parsed = outboundEmailBatchPayloadSchema.safeParse(approval?.payload);
      if (!approval || !parsed.success || !["pending", "proposed"].includes(approval.status) ||
          !["outbound_email_batch", "outbound_email_send_batch"].includes(approval.actionType) ||
          parsed.data.drafts.length !== 1 || parsed.data.followUp?.campaignId !== row.campaignId ||
          parsed.data.followUp.recipients[0]?.recipientId !== row.recipientId) throw new Error();
      setReview({
        approval,
        id: row.recipientId,
        message: { ...parsed.data.drafts[0]!.message, approvalId: approval.id },
        sendOnExecution: approval.actionType === "outbound_email_send_batch"
      });
      if (!id) router.refresh();
    } catch {
      setError("Could not verify this draft. Check Approvals before trying again. Nothing was sent.");
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    if (!canManage || busy || !review?.message.approvalId) return;
    setBusy(review.id);
    setError(null);
    try {
      await api(`/approvals/${encodeURIComponent(review.message.approvalId)}/approve`, reviewedAction(review.approval, "approve"));
      setApproved((ids) => [...ids, review.id]);
      setReview(null);
      router.refresh();
    } catch (error) {
      setError(operatorActionErrorMessage(error, "Could not verify approval. Check Approvals before trying again. Nothing was sent."));
    } finally {
      setBusy(null);
    }
  }

  const remaining = rows.filter((row) => !approved.includes(row.recipientId));
  // Keep the receipt mounted across refreshes even if only paused reminders remain.
  return (
    <>
      {approved.length > 0 && <p role="status" className="text-sm text-[var(--success)]">Follow-up approved. Nothing was sent.</p>}
      {error && !review && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
      {!remaining.length && !hasPaused && <p className="text-sm text-[var(--text-secondary)]">No individual follow-ups awaiting review.</p>}
      <ul hidden={!remaining.length} className="space-y-3">
        {remaining.map((row) => {
          const date = describeTaskDueDate(row.followUpDueAt);
          return (
            <li key={row.recipientId} className="min-w-0 space-y-2 rounded-lg bg-[var(--surface-0)] p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="min-w-0 flex-1 font-semibold">{row.prospectName}</h3>
                {date && <span className="text-xs text-[var(--text-muted)]">Due {date.label}</span>}
              </div>
              <p className="text-xs font-medium text-[var(--accent)]">Duder’s draft</p>
              <p className="font-medium">{row.preview.subject}</p>
              <p className="line-clamp-3 whitespace-pre-wrap text-[var(--text-secondary)]">{row.preview.body}</p>
              {canManage ? (
                <button type="button" className="sb-btn-primary w-full sm:w-auto" disabled={busy !== null} onClick={() => void open(row)}>
                  {busy === row.recipientId && !review ? "Opening…" : "Approve"}
                </button>
              ) : <p>A member or owner can approve this draft.</p>}
            </li>
          );
        })}
      </ul>
      {review && canManage && (
        <ApprovalPreviewSheet artistId={artistId} followUp={{
          revision: review.approval.revision, message: review.message, sendOnExecution: review.sendOnExecution, busy: busy !== null, error,
          onConfirm: () => void confirm(), onClose: () => { setReview(null); setError(null); }
        }} />
      )}
    </>
  );
}
