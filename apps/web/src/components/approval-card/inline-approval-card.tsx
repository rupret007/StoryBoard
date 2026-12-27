"use client";

import { ApprovalEmailPreview } from "@/app/(app)/approvals/approval-email-preview";
import { GMAIL_NOT_CONNECTED } from "@storyboard/shared";
import { GuardrailFindings } from "./guardrail-badge";
import { useApprovalDecision } from "./use-approval-decision";

const states = { sent: "Sent", drafted: "Gmail draft created", uncertain: "Delivery uncertain · Check Gmail before retrying",
  failed: "Delivery failed", simulated: "Simulation only", pending: "Execution pending", none: "" };
const secondary = "sb-btn-secondary min-h-11 min-w-11";

// Never show the raw mailbox id (a SHA-256 hash for a connected Gmail account) to a
// human. The raw value still travels on `card.mailbox` for the revision/mailbox binding.
function mailboxLabel(mailbox: string) {
  if (mailbox === "mock") return "No Gmail to send from";
  if (mailbox === "env") return "Configured mailbox";
  return "Connected Gmail";
}

export function InlineApprovalCard({ artistId, approvalId }: { artistId: string; approvalId: string }) {
  const { card, draft, setDraft, busy, notice, run, heading, history, toggleHistory, needsRefresh, acknowledgeRefresh } = useApprovalDecision(artistId, approvalId);
  const blocked = !card || !["warn", "pass"].includes(card.report?.verdict) || Boolean(card?.mailboxChanged);
  return <section aria-label="Review email" className="min-w-0 space-y-3 rounded-[var(--radius-lg)] border border-[var(--border)] p-3 text-sm wrap-anywhere">
    <h3 tabIndex={-1} ref={heading} className="scroll-mt-24 font-semibold" aria-live="polite">
      {card ? `Revision ${card.revision} · ${states[card.delivery] || card.status}` : "Email review"}
    </h3>
    {needsRefresh && card ? <p role="alert" className="rounded-lg border border-[var(--warning)] p-2">
      {notice}{" "}
      <button type="button" className="min-h-11 min-w-11 underline" disabled={busy} onClick={acknowledgeRefresh}>I&apos;ve reviewed this</button>
    </p> : notice === GMAIL_NOT_CONNECTED
      ? <p role="alert" className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning)]/10 p-2">{notice}</p>
      : <p role="status">{notice || (busy ? "Checking…" : !card ? "Loading draft…" : "")}</p>}
    {card && <>
      {card.mailboxChanged && <p role="alert">The Gmail account for this band changed. Review it again before sending. Reject is still available.</p>}
      <p>Mailbox · {mailboxLabel(card.mailbox)}<br />Thread · {card.threadId ?? "New conversation"}</p>
      <ApprovalEmailPreview id={approvalId} payload={{ drafts: [{ message: card.message }] }} />
      <GuardrailFindings report={card.report} />
      {draft ? <form className="space-y-3" onSubmit={event => { event.preventDefault(); void run("edit"); }}>
        <h4 className="font-semibold">Unsaved changes</h4>
        <label className="block">Recipient
          <input autoFocus={!needsRefresh} className="sb-input min-h-11 w-full" type="email" required maxLength={320} readOnly={card.recipientLocked}
            disabled={busy} value={draft.to} onChange={e => setDraft({ ...draft, to: e.target.value })} />
        </label>
        {card.recipientLocked && <p>Recipient locked to the source conversation or campaign.</p>}
        <label className="block">Subject
          <input className="sb-input min-h-11 w-full" required maxLength={200} disabled={busy}
            value={draft.subject} onChange={e => setDraft({ ...draft, subject: e.target.value })} />
        </label>
        <label className="block">Body
          <textarea rows={8} className="sb-input min-h-36 w-full" required maxLength={10000} disabled={busy}
            value={draft.body} onChange={e => setDraft({ ...draft, body: e.target.value })} />
        </label>
        <div className="flex flex-wrap gap-2">
          <button className="sb-btn-primary min-h-11" disabled={busy || needsRefresh || !card.canEdit}>Save revision</button>
          <button type="button" className={secondary} disabled={busy} onClick={() => { setDraft(undefined); heading.current?.focus(); }}>Discard changes</button>
        </div>
      </form> : <div className="flex flex-wrap gap-2">
        {card.canEdit && <button className={secondary} disabled={busy || needsRefresh} onClick={() => setDraft(card.message)}>Edit draft</button>}
        {card.canDecide && <>
          <button className={secondary} disabled={busy || blocked || needsRefresh} onClick={() => void run("approve")}>Approve only</button>
          {card.canSend && <button className="sb-btn-primary min-h-11" disabled={busy || blocked || needsRefresh} onClick={() => void run("approve_and_send")}>Approve &amp; Send</button>}
          <button className={secondary} disabled={busy || needsRefresh} onClick={() => void run("reject")}>Reject</button>
        </>}
      </div>}
    </>}
    <div className="flex flex-wrap gap-2">
      <button className={secondary} disabled={busy} onClick={() => void run("refresh")}>Refresh</button>
      {card?.canReadHistory && <button className={secondary} disabled={busy} aria-expanded={Boolean(history)} onClick={() => void toggleHistory()}>Decision history</button>}
      <a className="inline-flex min-h-11 items-center text-[var(--accent)] underline" href={`/approvals#approval-${encodeURIComponent(approvalId)}`}>Open Approvals</a>
    </div>
    {history && (history.length ? <ol>{history.map(row => <li key={row.id}>Revision {row.expectedRevision} · {row.kind} · {row.outcome}</li>)}</ol> : <p>No decisions yet.</p>)}
  </section>;
}
