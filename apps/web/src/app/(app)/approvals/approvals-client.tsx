"use client";

import { reviewedAction } from "@/lib/approval-review";

import { Badge, EmptyState, SurfaceCard } from "@storyboard/ui";
import {
  CircleAlert,
  CircleCheck,
  Info,
  Play,
  ShieldCheck,
  TriangleAlert
} from "lucide-react";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useCallback, useRef, useState } from "react";
import { GrokBotReviewDetails } from "@/components/grok-bot-review-details";
import { GuardrailBand, GuardrailResult } from "@/components/approval-card/guardrail-badge";
import { scopedApiFetch } from "@/lib/api";
import { outboundEmailBatchPayloadSchema, approvalEmailPreviews, approvalOneStep, CALENDAR_NOT_CONNECTED, calendarHoldBatchPayloadSchema, formatRecordedShowTime, GROKBOT_RESULT_REVIEW_ACTION, grokBotReviewResultSchema, operatorActionErrorMessage, savedPitchRefusalText, SHOW_PROMOTION_APPROVAL, showPromotionHref, SOCIAL_NO_ACCOUNT_NOTICE, UNCONFIRMED_APPROVAL_DECISION } from "@storyboard/shared";
import { ApprovalAgeNote, ApprovalEmailPreview, ApprovalPitchFit } from "./approval-email-preview";
import { GmailRefusal, BAND_MAILBOX_RECONNECT_STEP, PERSONAL_MAILBOX_RECONNECT_STEP, mailboxReconnectStep, personalMailboxNeedsReconnect, unverifiedBandMailbox, PitchSendResults, SendCheckbox, SendSelection, stickyApprovalActions, pitchSendChoice, usePitchSends } from "./pitch-sends";
import type {
  ApprovalLifecycleItem,
  ApprovalReconciliation,
  ApprovalReconciliationOutcome,
  ApprovalRequest,
  ApprovalWorkQueue
} from "@/lib/types";

type ReconciliationSubmission = {
  outcome: ApprovalReconciliationOutcome;
  checkedLocation: string;
  providerReference: string | null;
  note: string;
  observedAt: string;
  idempotencyKey: string;
};

function canReturnToReview(row: ApprovalLifecycleItem) {
  const data = row.payload;
  if (row.status !== "approved" || row.executionAttemptedAt ||
      !["none", "pending"].includes(row.executionState) || !isRecord(data) || data.bookingAgentCompliance || data.campaign) return false;
  if (data.followUp) {
    const batch = outboundEmailBatchPayloadSchema.safeParse(data);
    return batch.success && !!batch.data.followUp && ["outbound_email_batch", "outbound_email_send_batch"].includes(row.actionType);
  }
  return row.actionType === "outbound_email_batch" &&
    (typeof data.bookingReplyId === "string" || typeof data.quietNudgeFor === "string") &&
    Array.isArray(data.drafts) && data.drafts.length === 1;
}

// The page already reserves the phone header. Let native fragment jumps
// also clear the actions as receipts wrap, resize or disappear.
function trackActionHeight(bar: HTMLDivElement | null) {
  const queue = bar?.parentElement;
  if (!bar || !queue) return;
  const observer = new ResizeObserver(() => {
    queue.style.setProperty("--approval-actions-height", `${bar.offsetHeight}px`);
  });
  observer.observe(bar);
  return () => observer.disconnect();
}

export function ApprovalsClient({
  artistId,
  initialQueue,
  loadError,
  replyChecks,
  viewer = false
}: {
  artistId: string | null;
  initialQueue: ApprovalWorkQueue | null;
  loadError: string | null;
  replyChecks: ReactNode;
  viewer?: boolean;
}) {
  const router = useRouter();
  const apiFetch = scopedApiFetch(artistId);
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const publish = useCallback((id: string, revision: number, blocked: boolean) => {
    setChecks(old => ({ ...old, [artistId + ":" + id + ":" + revision]: blocked }));
  }, [artistId]);
  const blocked = (row: ApprovalLifecycleItem) => ["outbound_email_batch", "outbound_email_send_batch"].includes(row.actionType)
    && checks[artistId + ":" + row.id + ":" + row.revision] !== false;
  const sends = usePitchSends(apiFetch, () => router.refresh(), initialQueue);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [calendarRefusalId, setCalendarRefusalId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function runAction<T>(
    id: string,
    successMessage: string | ((result: T) => string),
    action: () => Promise<T>,
    failureMessage = UNCONFIRMED_APPROVAL_DECISION
  ): Promise<boolean> {
    setBusyId(id);
    sends.setNeedsGmail(null);
    setCalendarRefusalId(null);
    setActionError(null);
    setNotice(null);
    try {
      const result = await action();
      setNotice(typeof successMessage === "function" ? successMessage(result) : successMessage);
      router.refresh();
      return true;
    } catch (error) {
      if (initialQueue?.pendingDecision.some(row => row.id === id) && sends.showGmailRefusal(id, error)) return false;
      if (isRecord(error) && error.status === 400 && error.message === CALENDAR_NOT_CONNECTED) {
        setCalendarRefusalId(id);
        return false;
      }
      const reconnect = mailboxReconnectStep(error);
      setActionError(reconnect ? `Nothing was sent. ${reconnect}`
        : savedPitchRefusalText(error) ?? operatorActionErrorMessage(error, failureMessage));
      return false;
    } finally {
      setBusyId(null);
    }
  }

  function reviewed(id: string) {
    return [...initialQueue!.pendingDecision, ...initialQueue!.readyToExecute].find(row => row.id === id)!;
  }

  async function approve(id: string, exportOnly = false) {
    await runAction(id, exportOnly ? "Promotion approved for export. Open the kit to copy the drafts." : "Approval saved.", () =>
      apiFetch(`/approvals/${id}/approve`, reviewedAction(reviewed(id), "approve"))
    );
  }

  async function approveAndDraft(approval: ApprovalLifecycleItem) {
    setBusyId(approval.id);
    sends.setNeedsGmail(null);
    setCalendarRefusalId(null);
    setActionError(null);
    setNotice(null);
    let approved: ApprovalRequest;
    try {
      approved = await apiFetch<ApprovalRequest>(`/approvals/${approval.id}/approve`, reviewedAction(approval, "approve"));
    } catch (error) {
      if (!sends.showGmailRefusal(approval.id, error)) {
        setActionError(savedPitchRefusalText(error) ?? operatorActionErrorMessage(error, UNCONFIRMED_APPROVAL_DECISION));
      }
      setBusyId(null);
      return;
    }
    try {
      const result = await apiFetch<ApprovalRequest>(`/approvals/${approval.id}/execute`, reviewedAction(approved, "execute"));
      if (result.status !== "executed") {
        setActionError("Approval saved. Check the result in Approvals and check Gmail before trying again.");
        return;
      }
      const payload = isRecord(result.payload) ? result.payload : null;
      const gmail = isRecord(payload?.executionResult) ? payload.executionResult.gmailMode : null;
      setNotice(gmail === "mock" ? "Test drafts recorded." : "Draft result saved. Check Gmail Drafts for the messages.");
    } catch (error) {
      setActionError(unverifiedBandMailbox(error)
        ? `Approval saved. Nothing was sent. ${BAND_MAILBOX_RECONNECT_STEP}`
        : personalMailboxNeedsReconnect(error)
          ? `Approval saved. Nothing was sent. ${PERSONAL_MAILBOX_RECONNECT_STEP}`
          : `Approval saved. ${savedPitchRefusalText(error) ?? operatorActionErrorMessage(error, "Refresh Approvals and check Gmail Drafts before trying again.")}`);
    } finally {
      setBusyId(null);
      router.refresh();
    }
  }

  async function returnToReview(row: ApprovalLifecycleItem) {
    if (!canReturnToReview(row)) return;
    const failure = "Refresh Approvals to check this draft before trying again.";
    const message = isRecord(row.payload) && row.payload.followUp
      ? "Back in review. Set aside the old reminder, then check the campaign dates in Booking."
      : "Back in review. Reject an outdated draft, then open the latest reply in Booking. The show is unchanged.";
    await runAction(row.id, message, async () => {
      const result = await apiFetch<{ outcome: string; approval?: ApprovalRequest }>(`/approvals/${row.id}/content`, {
        ...reviewedAction(row, "return-to-review", { returnToReview: true }), method: "PATCH"
      });
      if (!["applied", "duplicate"].includes(result.outcome) || result.approval?.id !== row.id ||
          result.approval?.revision !== row.revision + 1 || result.approval?.status !== "pending") throw new Error(failure);
    }, failure);
  }

  async function reject(id: string) {
    const succeeded = await runAction(id, "Set aside.", () =>
      apiFetch(`/approvals/${id}/reject`, reviewedAction(reviewed(id), "reject", { reason: reason.trim() || undefined }))
    );
    if (succeeded) {
      setRejectId(null);
      setReason("");
    }
  }

  async function executeApproval(id: string, dryRun: boolean) {
    await runAction(
      id,
      dryRun
        ? "Preview saved. Review it before running this approval."
        : (result: ApprovalRequest) => {
            const payload = result.payload;
            return result.actionType === "social_post_batch" && result.status === "executed" &&
              isRecord(payload) && isRecord(payload.executionResult) && payload.executionResult.noAccount === true
              ? SOCIAL_NO_ACCOUNT_NOTICE : "Result saved. Review it in Approvals.";
          },
      () =>
        apiFetch<ApprovalRequest>(`/approvals/${id}/execute`, reviewedAction(reviewed(id), "execute", { dryRun })),
      dryRun
        ? "BandDuder couldn’t show the preview. Refresh Approvals, then try the preview again."
        : "BandDuder couldn’t confirm the result. Refresh Approvals and check the service involved before trying again."
    );
  }

  async function recordReconciliation(
    id: string,
    submission: ReconciliationSubmission
  ) {
    const successMessage =
      submission.outcome === "still_unknown"
        ? "Your check was saved. Keep this request on hold until you can confirm what happened."
        : submission.outcome === "external_effect_observed"
          ? "Your check was saved. Review what you found before linking it to BandDuder or making changes."
          : "Your check was saved. If you still need the work, prepare a new request for approval.";
    return runAction(id, successMessage, () =>
      apiFetch(`/approvals/${id}/reconciliations`, {
        method: "POST",
        json: submission
      }),
      "BandDuder couldn’t confirm your check was saved. Open Approvals in another tab to check. If it’s missing, submit this form again with the same details."
    );
  }

  const busy = sends.sending || busyId !== null;
  const sendResults = (
    <PitchSendResults sends={sends} canExecute={initialQueue?.capabilities.canExecute ?? false} disabled={busy}
      replyChecks={replyChecks} />
  );

  if (!initialQueue) {
    return (
      <div className="space-y-4">
        {sendResults}
        <SurfaceCard
          elevated
          className="border-red-500/30 bg-red-500/5"
        >
          <div className="flex gap-3" role="alert">
            <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-300" aria-hidden />
            <div>
              <h2 className="font-semibold text-red-100">
                Approval status unavailable
              </h2>
              <p className="mt-1 text-sm text-red-200/85">
                {loadError ?? "The approval queue could not be loaded."}
              </p>
              <p className="mt-2 text-xs text-[var(--text-muted)]">
                Check the connected service before repeating any work.
              </p>
            </div>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  const queue = initialQueue;
  const oneStepFor = (approval: ApprovalLifecycleItem) =>
    approval.actionType === "outbound_email_batch"
      ? approvalOneStep(approval.actionType, approvalEmailPreviews(approval.payload))
      : null;
  const canSend = Boolean(artistId && queue.capabilities.canDecide && queue.capabilities.canExecute);
  const pending = queue.pendingDecision.filter(({ id }) =>
    !sends.results.some((row) => row.approval.id === id && row.messages.length > 0));
  const sendChoices = canSend ? pending.filter((item) => item.capabilities.canApprove && pitchSendChoice(item)) : [];
  const hasActiveWork = queue.counts.attentionTotal > 0;
  const hasReceipt = Boolean(notice || actionError);
  const sectionClass = "scroll-mt-[calc(var(--approval-actions-height,0px)+1.5rem+env(safe-area-inset-top))] space-y-4";

  return (
    <GuardrailBand.Provider value={artistId}><GuardrailResult.Provider value={publish}>
    <div className="space-y-10">
      <ApprovalQueueSummary queue={queue} />
      {sendResults}

      <div ref={trackActionHeight} className={`${stickyApprovalActions} flex flex-col items-start ${hasReceipt ? "gap-2" : ""}`}>
        <div className="w-full space-y-2" aria-live="polite" aria-atomic="true">
          {actionError ? (
            <p
              role="alert"
              className="rounded-lg bg-red-500/10 px-4 py-3 text-sm text-red-200"
            >
              {actionError}
            </p>
          ) : null}
          {notice ? (
            <p className="rounded-lg bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100">
              {notice}
            </p>
          ) : null}
        </div>
        <SendSelection sends={sends} approvals={sendChoices.filter(row => !blocked(row))} disabled={busy} />
      </div>

      {!hasActiveWork ? (
        <EmptyState
          title="No approval work needs attention"
          description="You’re caught up."
          icon={<ShieldCheck className="h-6 w-6" />}
        />
      ) : null}

      {queue.executionInProgress.length > 0 ? (
        <section id="execution-in-progress" className={sectionClass} aria-labelledby="execution-in-progress-heading">
          <div>
            <h2 id="execution-in-progress-heading" className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-blue-200">
              <CircleAlert className="h-4 w-4" aria-hidden />
              Still working
            </h2>
            <p className="mt-2 max-w-3xl text-sm text-[var(--text-secondary)]">
              The first attempt may still be running. Refresh Approvals to check for a result before preparing a new request.
            </p>
          </div>
          {queue.executionInProgress.map((approval) => (
            <ApprovalCard
              key={approval.id}
              approval={approval}
              icon={<CircleAlert className="h-4 w-4 shrink-0 text-blue-300" aria-hidden />}
              className="border-blue-500/20 bg-[var(--surface-2)]/90"
              statusOverride="Still working"
            />
          ))}
        </section>
      ) : null}

      {queue.needsReconciliation.length > 0 ? (
        <section id="needs-reconciliation" className={sectionClass} aria-labelledby="needs-reconciliation-heading">
          <div>
            <h2 id="needs-reconciliation-heading" className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-red-200">
              <TriangleAlert className="h-4 w-4" aria-hidden />
              Results to check
            </h2>
            <p className="mt-2 max-w-3xl text-sm text-[var(--text-secondary)]">
              Check the saved result and the affected service before preparing a new request.
            </p>
          </div>
          {queue.needsReconciliation.map((approval) => (
            <ReconciliationCard
              key={approval.id}
              approval={approval}
              canReconcile={
                queue.capabilities.canReconcile &&
                approval.capabilities.canReconcile
              }
              viewer={viewer}
              busy={busyId === approval.id}
              onRecord={recordReconciliation}
            />
          ))}
        </section>
      ) : null}

      {pending.length > 0 ? (
        <section id="pending-decisions" className={sectionClass} aria-labelledby="pending-decisions-heading">
          <div>
            <h2 id="pending-decisions-heading" className="text-sm font-semibold uppercase tracking-wider text-violet-200">
              Needs a decision
            </h2>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              Review each request. For pitches, send one at a time or select several to send together.
            </p>
          </div>
          {pending.map((approval) => (
            <ApprovalCard
              key={approval.id}
              approval={approval}
              icon={null}
              className="border-violet-500/20 bg-[var(--surface-2)]/90"
              waitingSince={queue.observedAt}
            >
              {queue.capabilities.canDecide &&
              (approval.capabilities.canApprove || approval.capabilities.canReject) ? (
                <div className="flex shrink-0 flex-col gap-2 lg:w-48 lg:items-stretch">
                  {sends.needsGmail === approval.id ? <GmailRefusal /> : null}
                  {rejectId === approval.id ? (
                    <>
                      <label className="text-xs text-[var(--text-muted)]">
                        Rejection reason (optional)
                        <input
                          className="sb-input mt-1 text-xs"
                          aria-label={`Rejection reason (optional) for ${approval.title}`}
                          value={reason}
                          onChange={(event) => setReason(event.target.value)}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busy || !approval.capabilities.canReject}
                        onClick={() => void reject(approval.id)}
                        className="min-h-11 rounded-lg bg-red-500/15 px-4 py-2.5 text-sm font-semibold text-red-200 ring-1 ring-red-500/25 hover:bg-red-500/25 disabled:opacity-50"
                      >
                        Confirm reject
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setRejectId(null);
                          setReason("");
                        }}
                        className="sb-btn-ghost min-h-11 text-xs"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      {sendChoices.includes(approval) ? (
                        <>
                          <button type="button" className="sb-btn-primary min-h-11" disabled={busy || blocked(approval)}
                            onClick={() => void sends.send([approval])}>Approve and send</button>
                          <p className="text-xs leading-relaxed text-[var(--text-muted)]">{pitchSendChoice(approval)?.effect}</p>
                          <SendCheckbox sends={sends} approval={approval} disabled={busy || blocked(approval)} />
                        </>
                      ) : null}
                      {approval.capabilities.canApprove && queue.capabilities.canExecute && oneStepFor(approval) ? (
                        <>
                          <button
                            type="button"
                            disabled={busy || blocked(approval)}
                            onClick={() => void approveAndDraft(approval)}
                            className="min-h-11 rounded-lg bg-emerald-500/25 px-4 py-2.5 text-sm font-semibold text-emerald-100 ring-1 ring-emerald-400/50 hover:bg-emerald-500/35 disabled:opacity-50"
                          >
                            {busyId === approval.id ? "Working…" : oneStepFor(approval)!.label}
                          </button>
                          <p className="text-xs leading-relaxed text-[var(--text-muted)]">{oneStepFor(approval)!.effect}</p>
                        </>
                      ) : null}
                      {approval.capabilities.canApprove ? (
                        <button
                          type="button"
                          disabled={busy || blocked(approval)}
                          onClick={() => void approve(approval.id, approval.actionType === SHOW_PROMOTION_APPROVAL)}
                          className="min-h-11 rounded-lg bg-emerald-500/15 px-4 py-2.5 text-sm font-semibold text-emerald-200 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          {approval.actionType === SHOW_PROMOTION_APPROVAL
                              ? "Approve for export"
                              : sendChoices.includes(approval) || (queue.capabilities.canExecute && oneStepFor(approval)) ? "Approve only" : "Approve"}
                        </button>
                      ) : null}
                      {approval.capabilities.canReject ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setNotice(null);
                            setRejectId(approval.id);
                          }}
                          className="sb-btn-secondary min-h-11"
                        >
                          Reject
                        </button>
                      ) : null}
                    </>
                  )}
                </div>
              ) : viewer ? null : (
                <ReadOnlyNote />
              )}
            </ApprovalCard>
          ))}
        </section>
      ) : null}

      {queue.readyToExecute.length > 0 ? (
        <section id="ready-to-execute" className={sectionClass} aria-labelledby="ready-to-execute-heading">
          <div>
            <h2 id="ready-to-execute-heading" className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-cyan-100">
              <Play className="h-4 w-4" aria-hidden />
              Approved - ready to carry out
            </h2>
            <p className="mt-2 max-w-3xl text-sm text-[var(--text-secondary)]">
              Choose Preview only to see the work. Choose Carry out when you want BandDuder to do the approved action.
            </p>
          </div>
          {queue.readyToExecute.map((approval) => (
            <ApprovalCard
              key={approval.id}
              approval={approval}
              icon={approval.actionType === "calendar_hold_batch" ? null : <Play className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden />}
              className="border-cyan-500/20 bg-[var(--surface-2)]/90"
              waitingSince={queue.observedAt}
            >
              {queue.capabilities.canExecute && approval.capabilities.canExecute ? (
                <div className="flex shrink-0 flex-col gap-2 lg:w-48 lg:items-stretch">
                  {calendarRefusalId === approval.id ? (
                    <div role="alert" ref={revealCalendarRefusal} className="scroll-mb-24 space-y-3 text-sm">
                      <p className="text-[var(--warning)]">{CALENDAR_NOT_CONNECTED}</p>
                      <a className="sb-btn-primary w-full text-center"
                        href="/operations?tab=events#subscribe-calendar">Use the private calendar link on Shows</a>
                    </div>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy || blocked(approval)}
                    onClick={() => void (approval.actionType === "outbound_email_send_batch"
                      ? sends.send([approval], true)
                      : executeApproval(approval.id, false))}
                    className={calendarRefusalId === approval.id ? "sb-btn-secondary"
                      : "min-h-11 rounded-lg bg-cyan-500/15 px-4 py-2.5 text-sm font-semibold text-cyan-100 ring-1 ring-cyan-500/35 hover:bg-cyan-500/25 disabled:opacity-50"}
                  >
                    Carry out
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void executeApproval(approval.id, true)}
                    className="sb-btn-secondary min-h-11 text-xs"
                  >
                    Preview only
                  </button>
                  {artistId && !viewer && queue.capabilities.canDecide && canReturnToReview(approval) ? (
                    <button type="button" disabled={busy} className="sb-btn-secondary min-h-11 text-xs"
                      onClick={() => void returnToReview(approval)}>
                      Return to review
                    </button>
                  ) : null}
                </div>
              ) : viewer ? null : (
                <ReadOnlyNote />
              )}
            </ApprovalCard>
          ))}
        </section>
      ) : null}

      {queue.approvedNotExecutable.length > 0 ? (
        <section id="approved-decisions" className={sectionClass} aria-labelledby="approved-decisions-heading">
          <div>
            <h2 id="approved-decisions-heading" className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <Info className="h-4 w-4" aria-hidden />
              Approved - nothing left to do
            </h2>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              These decisions are complete.
            </p>
          </div>
          {queue.approvedNotExecutable.map((approval) => (
            <ApprovalCard
              key={approval.id}
              approval={approval}
              icon={<CircleCheck className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden />}
              className="border-[var(--border)] bg-[var(--surface-1)]"
            />
          ))}
        </section>
      ) : null}

      {queue.reconciled.length > 0 ? (
        <section id="reconciled" className={sectionClass} aria-labelledby="reconciled-heading">
          <div>
            <h2 id="reconciled-heading" className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-cyan-100">
              <CircleCheck className="h-4 w-4" aria-hidden />
              Checked results
            </h2>
            <p className="mt-2 max-w-3xl text-sm text-[var(--text-secondary)]">
              These checks record what someone found in the affected service. The original approvals are kept for reference.
            </p>
          </div>
          {queue.reconciled.map((approval) => (
            <ResolvedReconciliationCard key={approval.id} approval={approval} />
          ))}
        </section>
      ) : null}
    </div>
    </GuardrailResult.Provider></GuardrailBand.Provider>
  );
}

function ApprovalQueueSummary({ queue }: { queue: ApprovalWorkQueue }) {
  const cards = [
    { href: "#needs-reconciliation", label: "Results to check", value: queue.counts.needsReconciliation, tone: "text-red-200" },
    { href: "#pending-decisions", label: "Needs a decision", value: queue.counts.pendingDecision, tone: "text-amber-200" },
    { href: "#ready-to-execute", label: "Ready to carry out", value: queue.counts.readyToExecute, tone: "text-cyan-100" },
    { href: "#execution-in-progress", label: "Still working", value: queue.counts.executionInProgress, tone: "text-blue-200" },
    { href: "#reconciled", label: "Checked results", value: queue.counts.reconciled, tone: "text-emerald-200" }
  ];
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-label="Approval work summary">
        {cards.map((card) => (
          <a key={card.label} href={card.href} className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-4 transition hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]">
            <p className="text-xs font-semibold text-[var(--text-muted)]">{card.label}</p>
            <p className={`mt-2 text-3xl font-semibold tabular-nums ${card.tone}`}>{card.value}</p>
          </a>
        ))}
      </div>
      <p className="mt-2 text-right text-[11px] text-[var(--text-muted)]">
        Status observed {formatDateTime(queue.observedAt)}
      </p>
    </div>
  );
}

export function campaignRetryHref(approval: ApprovalLifecycleItem): string | null {
  const summary = approval.deliverySummary;
  if (!approval.campaignId || !approval.executionAttemptedAt || approval.actionType !== "outbound_email_send_batch" ||
      approval.lifecycleStage !== "failed_needs_reconciliation" || !summary || summary.failed === 0 ||
      summary.total !== summary.sent + summary.failed) return null;
  return `/booking?tab=campaigns#campaign-${encodeURIComponent(approval.campaignId)}`;
}

function ReconciliationCard({
  approval,
  canReconcile,
  viewer = false,
  busy,
  onRecord
}: {
  approval: ApprovalLifecycleItem;
  canReconcile: boolean;
  viewer?: boolean;
  busy: boolean;
  onRecord: (
    id: string,
    submission: ReconciliationSubmission
  ) => Promise<boolean>;
}) {
  const unknown = approval.lifecycleStage === "execution_unknown";
  const retryHref = campaignRetryHref(approval);
  const [outcome, setOutcome] =
    useState<ApprovalReconciliationOutcome>("still_unknown");
  const [checkedLocation, setCheckedLocation] = useState("");
  const [providerReference, setProviderReference] = useState("");
  const [note, setNote] = useState("");
  const submissionRef = useRef<{
    fingerprint: string;
    submission: ReconciliationSubmission;
  } | null>(null);

  function changeDraft(change: () => void) {
    submissionRef.current = null;
    change();
  }

  async function submit() {
    const normalized = {
      outcome,
      checkedLocation: checkedLocation.trim(),
      providerReference:
        outcome === "external_effect_observed"
          ? providerReference.trim()
          : null,
      note: note.trim()
    };
    const fingerprint = JSON.stringify(normalized);
    let prepared = submissionRef.current;
    if (!prepared || prepared.fingerprint !== fingerprint) {
      prepared = {
        fingerprint,
        submission: {
          ...normalized,
          observedAt: new Date().toISOString(),
          idempotencyKey: globalThis.crypto.randomUUID()
        }
      };
      submissionRef.current = prepared;
    }
    const succeeded = await onRecord(approval.id, prepared.submission);
    if (succeeded) {
      submissionRef.current = null;
      setOutcome("still_unknown");
      setCheckedLocation("");
      setProviderReference("");
      setNote("");
    }
  }

  const formValid =
    checkedLocation.trim().length >= 2 &&
    note.trim().length >= 10 &&
    (outcome !== "external_effect_observed" ||
      providerReference.trim().length > 0);

  return (
    <ApprovalCard
      approval={approval}
      icon={<TriangleAlert className={`h-4 w-4 shrink-0 ${unknown ? "text-amber-300" : "text-red-300"}`} aria-hidden />}
      className={unknown ? "border-amber-500/30 bg-amber-500/5" : "border-red-500/30 bg-red-500/5"}
      statusOverride={unknown ? "Outcome unknown" : "Did not finish"}
    >
      <div className="w-full max-w-md space-y-3 lg:w-[25rem]">
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3 text-xs text-[var(--text-secondary)]">
          <p className="font-semibold text-[var(--text-primary)]">
            {retryHref ? "Prepare a new approval for the rejected emails" : unknown ? "Do not run this request again" : "This request cannot run again"}
          </p>
          <p className="mt-1 leading-relaxed">
            {retryHref ? "Check Gmail and the failed addresses. Then open the campaign to prepare a new approval."
              : unknown
              ? "BandDuder couldn’t confirm what happened. Check the service and Activity before preparing a new request."
              : "Check the affected service and record what you find before preparing a new request."}
          </p>
          {retryHref ? (
            <a className="sb-btn-secondary mt-2 min-h-11" href={retryHref}>
              Open campaign to prepare retry
            </a>
          ) : null}
        </div>
        {canReconcile ? (
          <form
            className="space-y-3 rounded-lg border border-cyan-500/20 bg-[var(--surface-0)] p-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (formValid) void submit();
            }}
          >
            <div>
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                Record a provider check
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                Record what you found when you checked the service.
              </p>
            </div>
            <label className="block">
              <span className="sb-label">What did you find?</span>
              <select
                className="sb-select mt-1.5"
                value={outcome}
                disabled={busy}
                onChange={(event) =>
                  changeDraft(() =>
                    setOutcome(event.target.value as ApprovalReconciliationOutcome)
                  )
                }
              >
                <option value="still_unknown">Still unsure what happened</option>
                <option value="external_effect_observed">I found it</option>
                <option value="no_external_effect_observed">Nothing was created</option>
              </select>
            </label>
            <label className="block">
              <span className="sb-label">Where did you check?</span>
              <input
                required
                minLength={2}
                maxLength={300}
                className="sb-input mt-1.5"
                value={checkedLocation}
                disabled={busy}
                onChange={(event) =>
                  changeDraft(() => setCheckedLocation(event.target.value))
                }
                placeholder="Google Calendar, Drive search, Gmail, or another provider view"
              />
            </label>
            {outcome === "external_effect_observed" ? (
              <div>
                <label className="sb-label" htmlFor={`provider-reference-${approval.id}`}>Provider reference</label>
                <input
                  id={`provider-reference-${approval.id}`}
                  aria-describedby={`provider-reference-help-${approval.id}`}
                  required
                  maxLength={500}
                  className="sb-input mt-1.5"
                  value={providerReference}
                  disabled={busy}
                  onChange={(event) =>
                    changeDraft(() => setProviderReference(event.target.value))
                  }
                  placeholder="Calendar event ID, Drive URL, Gmail draft ID, or another stable reference"
                />
                <p id={`provider-reference-help-${approval.id}`} className="mt-1 block text-xs text-[var(--text-muted)]">
                  A reference records what exists; it does not establish that the requested work succeeded.
                </p>
              </div>
            ) : null}
            <label className="block">
              <span className="sb-label">Review note</span>
              <textarea
                required
                minLength={10}
                maxLength={2000}
                className="sb-input mt-1.5 min-h-24"
                value={note}
                disabled={busy}
                onChange={(event) =>
                  changeDraft(() => setNote(event.target.value))
                }
                placeholder="Describe the search, result, and what another band member should know."
              />
            </label>
            <button
              type="submit"
              className="sb-btn-primary min-h-11 w-full"
              disabled={busy || !formValid}
            >
              {busy ? "Saving…" : "Save what you found"}
            </button>
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              If your connection drops, keep this form open. Submitting it again with the same details reuses your first check.
            </p>
          </form>
        ) : viewer ? null : (
          <ReadOnlyNote />
        )}
      </div>
    </ApprovalCard>
  );
}

function ResolvedReconciliationCard({
  approval
}: {
  approval: ApprovalLifecycleItem;
}) {
  const externalEffect =
    approval.lifecycleStage === "reconciled_external_effect";
  return (
    <ApprovalCard
      approval={approval}
      icon={
        externalEffect ? (
          <Info className="h-4 w-4 shrink-0 text-amber-300" aria-hidden />
        ) : (
          <CircleCheck className="h-4 w-4 shrink-0 text-cyan-200" aria-hidden />
        )
      }
      className={
        externalEffect
          ? "border-amber-500/20 bg-amber-500/5"
          : "border-cyan-500/20 bg-cyan-500/5"
      }
      statusOverride={
        externalEffect
          ? "Found it"
          : "Nothing was created"
      }
    >
      <div className="max-w-sm rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3 text-xs text-[var(--text-secondary)]">
        <p className="font-semibold text-[var(--text-primary)]">
          {externalEffect
            ? "Verify and link or repair manually"
            : "Separate new work may be prepared"}
        </p>
        <p className="mt-1 leading-relaxed">
          {externalEffect
            ? "Check that what was found matches the request before linking it to BandDuder or making changes."
            : "Someone checked the affected service and found no result. If you still need the work, prepare a new request for approval."}
        </p>
      </div>
    </ApprovalCard>
  );
}

function ApprovalCard({
  approval,
  icon,
  className,
  statusOverride,
  waitingSince,
  children
}: {
  approval: ApprovalLifecycleItem;
  icon: ReactNode;
  className: string;
  statusOverride?: string;
  /** Server time to measure a waiting decision against. Set only where age matters. */
  waitingSince?: string;
  children?: ReactNode;
}) {
  const email = approval.actionType === "outbound_email_batch" || approval.actionType === "outbound_email_send_batch";
  const grokResult = approval.actionType === GROKBOT_RESULT_REVIEW_ACTION && isRecord(approval.payload)
    ? grokBotReviewResultSchema.safeParse(approval.payload.result) : null;
  return (
    <SurfaceCard
      elevated
      className={className}
    >
      <article id={`approval-${approval.id}`} className="scroll-mt-6" aria-labelledby={`approval-title-${approval.id}`}>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {icon}
              <h3 id={`approval-title-${approval.id}`} className="font-semibold text-[var(--text-primary)]">
                {approval.title}
              </h3>
              <Badge variant={approval.lifecycleStage === "failed_needs_reconciliation" ? "danger" : approval.lifecycleStage === "execution_unknown" ? "warning" : "neutral"}>
                {statusOverride ?? friendlyLabel(approval.status)}
              </Badge>
              {approval.actionType !== "calendar_hold_batch" ? (
                <Badge variant="violet">{grokResult?.success ? "Grok Bot review" : friendlyLabel(approval.actionType)}</Badge>
              ) : null}
            </div>
            <ApprovalMetadata approval={approval} />
            {waitingSince ? (
              <ApprovalAgeNote createdAt={approval.createdAt} observedAt={waitingSince}
                email={email} approved={approval.status === "approved"} />
            ) : null}
            {approval.pitchFit ? <ApprovalPitchFit fit={approval.pitchFit} /> : null}
            <ApprovalEmailPreview payload={approval.payload} id={approval.id} binding={approval}
              check={["pending", "proposed", "approved"].includes(approval.status) &&
                ["outbound_email_batch", "outbound_email_send_batch"].includes(approval.actionType)}
              key={approval.updatedAt} />
            {approval.actionType === "calendar_hold_batch" ? <CalendarApprovalPreview payload={approval.payload} /> : null}
            {approval.promotionDatesExpired ? (
              <p className="mt-2 text-sm">Campaign dates have passed. Request approval for the remaining drafts in the promotion kit.</p>
            ) : null}
            {approval.actionType === SHOW_PROMOTION_APPROVAL && approval.eventId ? (
              <a className="mt-2 inline-flex min-h-11 items-center text-sm underline" href={showPromotionHref(approval.eventId)}>Open promotion kit</a>
            ) : null}
            <DeliverySummary approval={approval} />
            <ApprovalLinks approval={approval} />
            <ReconciliationHistory receipts={approval.reconciliations} />
            {grokResult?.success ? (
              <div className="mt-4"><GrokBotReviewDetails result={grokResult.data} /></div>
            ) : <PayloadPreview payload={approval.payload} title={approval.title} />}
          </div>
          {children}
        </div>
      </article>
    </SurfaceCard>
  );
}

function ApprovalMetadata({ approval }: { approval: ApprovalLifecycleItem }) {
  function timestamp(label: string, at: string, by?: string | null) {
    return (
      <div className="flex min-w-0 gap-1">
        <dt>{label}</dt>
        <dd className="flex flex-wrap gap-x-2 [overflow-wrap:anywhere]">
          {formatDateTime(at)} {by ? <span className="flex gap-1">by <span>{by}</span></span> : null}
        </dd>
      </div>
    );
  }

  return (
    <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-[var(--text-muted)]">
      {timestamp("Proposed", approval.createdAt, approval.proposedBy)}
      {approval.approvedAt ? timestamp("Approved", approval.approvedAt, approval.approvedBy) : null}
      {approval.executionAttemptedAt ? timestamp("Attempted", approval.executionAttemptedAt) : null}
    </dl>
  );
}

function DeliverySummary({ approval }: { approval: ApprovalLifecycleItem }) {
  const summary = approval.deliverySummary;
  const payload = isRecord(approval.payload) ? approval.payload : null;
  const chips: string[] = [];
  if (payload?.dryRunPreview != null) chips.push("dry-run preview saved");
  if (payload?.executionResult != null) chips.push("Result saved");
  if (payload?.executionError != null) chips.push("Work needs review. Check the result before trying again.");
  if (summary?.total) {
    for (const key of ["sent", "drafted", "failed", "unknown", "sending", "pending"] as const) {
      if (summary[key] > 0) chips.push(`${summary[key]} ${key}`);
    }
  }
  if (!chips.length) return null;
  return <div className="mt-3 flex flex-wrap gap-1.5">{chips.map((chip) => <span key={chip} className="rounded-md bg-[var(--surface-0)] px-2 py-1 font-mono text-[10px] text-[var(--text-secondary)]">{chip}</span>)}</div>;
}

function ApprovalLinks({ approval }: { approval: ApprovalLifecycleItem }) {
  const links = [
    approval.eventId ? { href: `/operations/events/${approval.eventId}`, label: "Open event" } : null,
    approval.campaignId ? { href: "/booking-campaigns", label: "Open campaign" } : null,
    approval.opportunityId ? { href: "/booking", label: "Open booking" } : null,
    approval.managerRecommendationId ? { href: "/manager", label: "Open Manager" } : null
  ].filter((link): link is { href: string; label: string } => link !== null);
  if (!links.length) return null;
  return <div className="mt-3 flex flex-wrap gap-2">{links.map((link) => <a key={`${link.href}-${link.label}`} className="sb-btn-secondary min-h-11" href={link.href}>{link.label}</a>)}</div>;
}

function ReconciliationHistory({
  receipts
}: {
  receipts: ApprovalReconciliation[];
}) {
  if (!receipts.length) return null;
  return (
    <section className="mt-4 rounded-[var(--radius-lg)] border border-cyan-500/20 bg-cyan-500/5 p-4" aria-label="Append-only reconciliation history">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-cyan-100">
          Provider-check history
        </h4>
        <Badge variant="accent">append-only · {receipts.length}</Badge>
      </div>
      <ol className="mt-3 space-y-3">
        {receipts.map((receipt) => {
          const evidence = reconciliationEvidence(receipt.evidence);
          return (
            <li key={receipt.id} className="rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={reconciliationOutcomeVariant(receipt.outcome)}>
                  {reconciliationOutcomeLabel(receipt.outcome)}
                </Badge>
                <span className="text-[11px] text-[var(--text-muted)]">
                  Observed {formatDateTime(receipt.observedAt)}
                  {receipt.actorLabel ? ` by ${receipt.actorLabel}` : ""}
                </span>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-secondary)]">
                {receipt.note}
              </p>
              {evidence.checkedLocation ? (
                <p className="mt-2 text-[11px] text-[var(--text-muted)]">
                  Checked: <span className="text-[var(--text-secondary)]">{evidence.checkedLocation}</span>
                </p>
              ) : null}
              {evidence.providerReference ? (
                <p className="mt-1 break-all text-[11px] text-[var(--text-muted)]">
                  Provider reference: <code className="text-[var(--text-secondary)]">{evidence.providerReference}</code>
                </p>
              ) : null}
              <p className="mt-2 text-[10px] text-[var(--text-muted)]">
                Receipt recorded {formatDateTime(receipt.createdAt)}
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function revealCalendarRefusal(node: HTMLDivElement | null) {
  node?.closest("article")?.scrollIntoView({ block: "start" });
  node?.scrollIntoView({ block: "nearest" });
}

function CalendarApprovalPreview({ payload }: { payload: unknown }) {
  const parsed = calendarHoldBatchPayloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  return <ul aria-label="Calendar events" className="mt-3 space-y-3 text-sm">
    {parsed.data.holds.map((hold, index) => <li key={index} className="space-y-1 break-words rounded-lg border border-[var(--border)] p-3">
      <p className="font-medium">{hold.kind === "confirmed" ? hold.title : `Hold for ${hold.title}`}</p>
      <p>Starts {formatRecordedShowTime(hold.start, hold.timeZone)}</p>
      <p>Ends {formatRecordedShowTime(hold.end, hold.timeZone)}</p>
      {hold.location ? <p>{hold.location}</p> : null}
      {hold.description ? <p className="whitespace-pre-wrap">{hold.description}</p> : null}
    </li>)}
  </ul>;
}

function PayloadPreview({ payload, title }: { payload: unknown; title: string }) {
  return (
    <details className="mt-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-0)]">
      <summary className="cursor-pointer px-4 py-3 text-xs font-medium text-[var(--text-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
        Review exact request payload for {title}
      </summary>
      <pre className="max-h-64 overflow-auto border-t border-[var(--border)] p-4 text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">
        {JSON.stringify(payload, null, 2)}
      </pre>
    </details>
  );
}

function ReadOnlyNote() {
  return <p className="max-w-48 text-xs leading-relaxed text-[var(--text-muted)]">You have view-only access. A member or owner can approve this.</p>;
}

function reconciliationEvidence(value: unknown) {
  if (!isRecord(value)) {
    return { checkedLocation: null, providerReference: null };
  }
  return {
    checkedLocation:
      typeof value.checkedLocation === "string" ? value.checkedLocation : null,
    providerReference:
      typeof value.providerReference === "string"
        ? value.providerReference
        : null
  };
}

function reconciliationOutcomeLabel(outcome: ApprovalReconciliationOutcome) {
  if (outcome === "still_unknown") return "Still unsure what happened";
  if (outcome === "external_effect_observed") return "Found it";
  return "Nothing was created";
}

function reconciliationOutcomeVariant(
  outcome: ApprovalReconciliationOutcome
): "warning" | "accent" | "neutral" {
  if (outcome === "still_unknown") return "warning";
  if (outcome === "external_effect_observed") return "accent";
  return "neutral";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function friendlyLabel(value: string) {
  return value === SHOW_PROMOTION_APPROVAL ? "Promotion draft" : value.replaceAll("_", " ");
}

function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "time unavailable" : date.toLocaleString();
}
