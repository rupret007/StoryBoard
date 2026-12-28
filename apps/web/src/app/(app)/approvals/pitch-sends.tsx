"use client";

import { reviewedAction } from "@/lib/approval-review";

import { approvalEmailPreviews, approvalOneStep, GMAIL_NOT_CONNECTED, operatorActionErrorMessage, SAVED_PITCH_REPAIR_STEP, savedPitchRefusalReason } from "@storyboard/shared";
import { useRef, useState, type ReactNode } from "react";
import type { apiFetch } from "@/lib/api";
import type { ApprovalLifecycleItem, ApprovalRequest } from "@/lib/types";

const SEND_EMAIL = "outbound_email_send_batch";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function recipientIds(payload: unknown) {
  const fields = record(payload);
  const campaign = record(fields.campaign ?? fields.followUp);
  return Array.isArray(campaign.recipients) ? campaign.recipients.map((recipient) => record(recipient).recipientId) : [];
}

export function pitchSendChoice(approval: ApprovalLifecycleItem) {
  const payload = record(approval.payload);
  const isCampaignDraft = approval.actionType === "outbound_email_batch" &&
    approval.campaignId && record(payload.campaign).campaignId === approval.campaignId &&
    !payload.followUp && !payload.bookingReplyId;
  if (approval.actionType !== SEND_EMAIL && !isCampaignDraft) return null;
  const emails = approvalEmailPreviews(approval.payload);
  if (emails.length > 25 || !emails.every(({ to, subject, body }) => to && subject && body)) return null;
  return approvalOneStep(SEND_EMAIL, emails);
}

export type SendResult = {
  approval: ApprovalLifecycleItem;
  messages: { to: string | null; subject: string | null; text: string }[];
  retry: boolean;
  nextStep: string | null;
  review?: "needs-reconciliation" | "execution-in-progress";
};

export type SendRefusal = { reason: string; nextStep: string };

export function unverifiedBandMailbox(cause: unknown): boolean {
  const { status, message } = record(cause);
  return status === 400 && message ===
    "Reconnect the band Google account to verify its mailbox before drafting or sending. Nothing was sent.";
}

export const BAND_MAILBOX_RECONNECT_STEP = "Reconnect band Gmail under Manage email accounts, then review this approval.";

export const PERSONAL_MAILBOX_RECONNECT_STEP = "Reconnect your Gmail under Manage email accounts, then review this approval.";

export function personalMailboxNeedsReconnect(cause: unknown): boolean {
  const { status, message } = record(cause);
  return status === 503 && message === "Your selected Gmail needs reconnecting. No email was sent.";
}


export function mailboxReconnectStep(cause: unknown): string | null {
  if (unverifiedBandMailbox(cause)) return BAND_MAILBOX_RECONNECT_STEP;
  if (personalMailboxNeedsReconnect(cause)) return PERSONAL_MAILBOX_RECONNECT_STEP;
  return null;
}

export function sendRefusal(cause: unknown): SendRefusal | null {
  const { status, message } = record(cause);
  if (personalMailboxNeedsReconnect(cause)) {
    return { reason: "Your selected Gmail needs reconnecting.", nextStep: PERSONAL_MAILBOX_RECONNECT_STEP };
  }
  if (status !== 400) return null;
  // A saved pitch with missing or unreadable details: show the specific problem.
  const savedPitch = savedPitchRefusalReason(cause);
  if (savedPitch) return { reason: savedPitch, nextStep: SAVED_PITCH_REPAIR_STEP };
  // The Gmail readiness guard refuses before the execution claim and can
  // clear after a band owner connects Gmail. Other 400s need review.
  if (message === GMAIL_NOT_CONNECTED || message === "Gmail is not connected for this band. Connect Gmail, then execute again. Nothing was sent.") {
    return null;
  }
  if (unverifiedBandMailbox(cause)) {
    return { reason: "Band Gmail’s mailbox could not be verified.", nextStep: BAND_MAILBOX_RECONNECT_STEP };
  }
  const text = typeof message === "string" ? message : "";
  const reviewRecipients = "Review the recipients before preparing a new pitch.";
  if (/ (?:is|are) marked do not contact\. Nothing was sent\.$/.test(text)) {
    return { reason: "This pitch includes a venue marked Do not contact.", nextStep: reviewRecipients };
  }
  if (/^(?:One recipient has|\d+ recipients have) opted out of booking email\. Nothing was sent\.$/.test(text)) {
    return { reason: "A recipient has opted out of booking email.", nextStep: reviewRecipients };
  }
  if (/\b(?:closed (?:booking|opportunity)|(?:booking|opportunity) (?:is |was |has been )?closed)\b/i.test(text)) {
    return { reason: "This booking is closed.", nextStep: "Open the booking to review its status." };
  }
  if (/\bcampaign\b.*\bchanged\b/i.test(text)) {
    return { reason: "The campaign or a recipient has changed.", nextStep: "Open the campaign and review the saved email addresses." };
  }
  if (/\b(?:recipient|email address)\b.*\b(?:changed|no longer matches)\b/i.test(text)) {
    return { reason: "The saved recipient has changed.", nextStep: "Review the venue’s email address before preparing a new pitch." };
  }
  if (text.startsWith("These follow-ups are no longer allowed")) {
    return { reason: "This follow-up is no longer eligible.", nextStep: "Review the booking and the campaign’s follow-up schedule." };
  }
  return { reason: "BandDuder refused this pitch.", nextStep: "Review the approval and booking details." };
}

export function reviewResult(approval: ApprovalLifecycleItem, receipt: ApprovalRequest | null, refusal: SendRefusal | null): SendResult {
  const execution = record(record(receipt?.payload).executionResult);
  const byRecipient = new Map((Array.isArray(execution.sent) ? execution.sent : []).map((entry) => {
    const result = record(entry);
    return [result.recipientId, result.status];
  }));
  const ids = recipientIds(approval.payload);
  const unclaimed = receipt?.status === "approved" && receipt.executionAttemptedAt === null;
  const blocked = unclaimed ? refusal : null;
  const retry = unclaimed && !blocked && sameReview(approval, receipt);
  const messages = approvalEmailPreviews(approval.payload).map(({ to, subject }, index) => {
    const status = byRecipient.get(ids[index]);
    let text = "Could not confirm send";
    if (blocked) text = "Not sent";
    if (status === "failed" || retry) text = "Send failed";
    if (status === "sent" && execution.gmailMode === "real") text = "Sent";
    if (status === "sent" && execution.gmailMode === "mock") text = "Test send recorded";
    return { to, subject, text };
  });
  const allSent = messages.length > 0 && messages.every(({ text }) => text === "Sent" || text === "Test send recorded");
  const review = receipt?.status === "failed" ? "needs-reconciliation"
    : receipt?.status === "approved" && receipt.executionAttemptedAt ? "execution-in-progress"
    : undefined;
  const nextStep = blocked ? `${blocked.reason} Nothing was sent. ${blocked.nextStep}`
    : refusal ? "Refresh Approvals to see the recorded send status."
    : retry ? "Check Gmail is connected for this band, then try this approved send again."
    : "Check Gmail before sending again. Refresh Approvals to see the recorded status.";
  return {
    approval, messages, retry, ...(review ? { review } : {}),
    nextStep: allSent ? null : nextStep
  };
}

type Picked = Pick<ApprovalLifecycleItem, "id" | "revision" | "contentHash">;
function sameReview(a: Picked, b: Picked) {
  return a.id === b.id && a.revision === b.revision && a.contentHash === b.contentHash;
}

type GmailBatch = { refused: ApprovalLifecycleItem[]; total: number };

function gmailNotConnected(cause: unknown) {
  const { status, message } = record(cause);
  return status === 400 && message === GMAIL_NOT_CONNECTED;
}

export function usePitchSends(fetchBand: typeof apiFetch, refresh: () => void, queue: import("@/lib/types").ApprovalWorkQueue | null, quick = false) {
  const [selected, setSelected] = useState<Picked[]>([]);
  const [changed, setChanged] = useState(0);
  const [previous, setPrevious] = useState(queue);
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<SendResult[]>([]);
  const [needsGmail, setNeedsGmail] = useState<string | GmailBatch | null>(null);
  function showGmailRefusal(id: string, cause: unknown) {
    if (!gmailNotConnected(cause)) return false;
    setNeedsGmail(id);
    return true;
  }
  const locked = useRef(false);

  if (previous !== queue && (selected.length || results.some(result => result.retry))) {
    setPrevious(queue);
    const current = queue?.pendingDecision ?? [];
    const remaining = selected.filter(pick => current.some(row => sameReview(row, pick)));
    if (remaining.length !== selected.length) {
      setChanged(selected.length - remaining.length);
      setSelected(remaining);
    }
    setResults(results.map(result => result.retry && [...current, ...(queue?.readyToExecute ?? [])].some(row =>
      row.id === result.approval.id && !sameReview(row, result.approval))
      ? { ...result, retry: false, nextStep: "This draft changed since you opened it. Review it again." } : result));
  }

  function toggleSelection({ id, revision, contentHash }: Picked) {
    setChanged(0);
    setSelected(rows => rows.some(row => row.id === id) ? rows.filter(row => row.id !== id) : [...rows, { id, revision, contentHash }]);
  }

  async function send(approvals: ApprovalLifecycleItem[], alreadyApproved = false) {
    if (locked.current || !approvals.length) return;
    locked.current = true;
    setNeedsGmail(null);
    setSending(true);
    setSelected((ids) => ids.filter(({ id }) => !approvals.some((approval) => approval.id === id)));
    const refused: ApprovalLifecycleItem[] = [];
    let refreshedAfterSend = false;
    try {
      for (let index = 0; index < approvals.length; index += 1) {
        const approval = approvals[index]!;
        const path = `/approvals/${encodeURIComponent(approval.id)}`;
        let reviewed: ApprovalRequest = approval;
        let result: SendResult | null = null;
        if (!alreadyApproved) {
          try {
            reviewed = await fetchBand<ApprovalRequest>(quick ? `/approvals/quick/${encodeURIComponent(approval.id)}/approve` : `${path}/approve`, reviewedAction(approval, "approve", { send: approval.actionType !== SEND_EMAIL }));
          } catch (cause) {
            if (!quick && gmailNotConnected(cause)) {
              refused.push(approval);
              continue;
            }
            const refusal = sendRefusal(cause);
            result = {
              approval,
              messages: [],
              retry: false,
              nextStep: refusal ? `${refusal.reason} ${refusal.nextStep}`
                : operatorActionErrorMessage(cause, "Could not confirm your approval. Refresh the queue to see its status before trying again.")
            };
          }
        }
        if (!result) {
          let receipt: ApprovalRequest | null;
          let refusal: SendRefusal | null = null;
          try {
            receipt = await fetchBand<ApprovalRequest>(`${path}/execute`, reviewedAction(reviewed, "execute"));
          } catch (cause) {
            refusal = sendRefusal(cause);
            receipt = await fetchBand<ApprovalRequest>(path, { cache: "no-store" }).catch(() => null);
          }
          result = reviewResult({ ...approval, revision: reviewed.revision, contentHash: reviewed.contentHash }, receipt, refusal);
        }
        const completed = result;
        setResults((rows) => [...rows.filter((row) => row.approval.id !== approval.id), completed]);
        if (!refreshedAfterSend && index < approvals.length - 1 &&
            completed.messages.some(({ text }) => text === "Sent" || text === "Test send recorded")) {
          refreshedAfterSend = true;
          refresh();
        }
      }
    } finally {
      // Wait for the whole selection before saying whether anything was sent.
      if (refused.length) {
        setNeedsGmail(approvals.length === 1 ? approvals[0]!.id : { refused, total: approvals.length });
      }
      locked.current = false;
      setSending(false);
      refresh();
    }
  }

  return { selected, changed, toggleSelection, sending, results, send, needsGmail, setNeedsGmail, showGmailRefusal };
}

type PitchSends = ReturnType<typeof usePitchSends>;

export function revealRefusal(node: HTMLElement | null) {
  node?.scrollIntoView({ block: "center" });
}

export function GmailRefusal({ batch }: { batch?: GmailBatch }) {
  const mixed = batch && batch.refused.length < batch.total;
  return (
    <div role="alert" ref={mixed ? undefined : revealRefusal} className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-4 py-3 text-sm text-[var(--text-primary)]">
      {mixed ? (
        <>
          <p ref={revealRefusal}>Gmail is not connected. Connect Gmail under Manage email accounts, then try these pitches again.</p>
          <ul className="mt-2 space-y-1">
            {batch.refused.map(({ id, title }) => (
              <li key={id} className="wrap-anywhere"><strong>Not sent</strong> · {title}</li>
            ))}
          </ul>
        </>
      ) : GMAIL_NOT_CONNECTED}
    </div>
  );
}

export const stickyApprovalActions = "sticky top-[calc(4rem+max(0.5rem,env(safe-area-inset-top)))] z-10 bg-[var(--canvas)] lg:top-2";

export function SendSelection({ sends, approvals, disabled }: {
  sends: PitchSends; approvals: ApprovalLifecycleItem[]; disabled: boolean;
}) {
  const selected = approvals.filter(row => sends.selected.some(pick => sameReview(pick, row)));
  if (!selected.length) return null;
  return (
    <button type="button" className="sb-btn-primary min-h-11 w-full sm:w-auto" disabled={disabled}
      onClick={() => void sends.send(selected)}>
      {`Approve and send ${selected.length} selected`}
    </button>
  );
}

export function SendCheckbox({ sends, approval, disabled }: {
  sends: PitchSends; approval: ApprovalLifecycleItem; disabled: boolean;
}) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input type="checkbox" aria-label={`Select ${approval.title} (${approvalEmailPreviews(approval.payload)[0]?.to})`}
        checked={sends.selected.some(pick => sameReview(pick, approval))} disabled={disabled}
        onChange={() => sends.toggleSelection(approval)} />
      Select to send together
    </label>
  );
}

export function PitchSendResults({ sends, canExecute, disabled, replyChecks }: {
  sends: PitchSends; canExecute: boolean; disabled: boolean; replyChecks: ReactNode;
}) {
  const warning = sends.changed ? <p role="alert">{sends.changed === 1
    ? "1 selected pitch changed since you picked it. Review it again."
    : `${sends.changed} selected pitches changed since you picked them. Review them again.`}</p> : null;
  const refusal = sends.needsGmail && typeof sends.needsGmail !== "string" ? <GmailRefusal batch={sends.needsGmail} /> : null;
  if (!sends.sending && !sends.results.length) return <>{warning}{refusal}{replyChecks}</>;
  return (
    <section aria-labelledby="pitch-send-results" className="space-y-2">
      {warning}
      <h2 id="pitch-send-results" className="font-semibold">Send results</h2>
      {refusal}
      <div aria-live="polite">
        {sends.sending ? <p role="status">Sending approved emails…</p> : null}
        <ul className="space-y-2">
          {sends.results.map(({ approval, messages, retry, nextStep, review }) => (
            <li key={approval.id} className="rounded-lg border border-[var(--border)] p-3">
              <h3 id={`pitch-send-result-${approval.id}`} tabIndex={-1} className="scroll-mt-20 font-semibold">
                {nextStep ? approval.title : `Approved and run: ${approval.title}.`}
              </h3>
              {messages.length ? (
                <ul className="space-y-1 text-sm">
                  {messages.map(({ to, subject, text }, index) => (
                    <li key={index} className="wrap-anywhere">
                      {to} · {subject} <strong>{text}</strong>
                    </li>
                  ))}
                </ul>
              ) : null}
              {nextStep ? <p className="mt-1 text-sm text-[var(--text-secondary)]">{nextStep}</p> : null}
              {review ? <a className="underline" href={`/approvals#${review}`}>Review in Approvals</a> : null}
              {retry && canExecute ? (
                <button type="button" className="sb-btn-secondary mt-2 min-h-11" disabled={disabled}
                  onClick={() => void sends.send([approval], true)}>Retry approved send</button>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      {replyChecks}
    </section>
  );
}
