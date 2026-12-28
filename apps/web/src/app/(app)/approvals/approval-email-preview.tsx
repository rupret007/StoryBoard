import { GuardrailBadge } from "@/components/approval-card/guardrail-badge";
import { approvalAge, approvalEmailPreviews } from "@storyboard/shared";
import type { ApprovalLifecycleItem } from "@/lib/types";

export function ApprovalPitchFit({ fit }: { fit: NonNullable<ApprovalLifecycleItem["pitchFit"]> }) {
  const score = fit.score === null ? null : fit.venueCount > 1
    ? `Average venue fit ${fit.score}/100 (${fit.scoredVenueCount} of ${fit.venueCount} venues scored)`
    : `Venue fit ${fit.score}/100`;
  return (
    <div className="mt-2 text-sm wrap-anywhere text-[var(--text-secondary)]">
      {score ? <p className="font-medium">{score}</p> : null}
      <p>{fit.reasons.join(" · ")}</p>
    </div>
  );
}

/** The email an approval will create or send, written out so it can be read without opening the raw request. */
export function ApprovalEmailPreview({ payload, id, check, binding }: { payload: unknown; id: string; check?: boolean; binding?: Pick<ApprovalLifecycleItem, "revision" | "contentHash" | "status"> }) {
  const emails = approvalEmailPreviews(payload);
  if (emails.length === 0) return null;
  const [first, ...rest] = emails;
  const moneyReview = payload && typeof payload === "object" && "moneyTermsReview" in payload && payload.moneyTermsReview === true;
  return (
    <div className="mt-4 space-y-3" data-testid="approval-email-preview">
      {check && <GuardrailBadge id={id} binding={emails.length === 1 ? binding : undefined} />}
      {moneyReview ? <p className="text-sm font-medium text-amber-100">Review pay and contract terms before approving this draft.</p> : null}
      <EmailBlock email={first!} heading={emails.length > 1 ? `Message 1 of ${emails.length}` : "The message"} id={`${id}-0`} />
      {rest.length > 0 ? (
        <details className="rounded-[var(--radius-lg)] border border-[var(--border)]">
          <summary className="cursor-pointer px-4 py-3 text-xs font-medium text-[var(--text-secondary)]">
            {`Show the other ${rest.length} ${rest.length === 1 ? "message" : "messages"}`}
          </summary>
          <div className="space-y-3 p-3">
            {rest.map((email, index) => (
              <EmailBlock key={`${id}-${index + 1}`} email={email} heading={`Message ${index + 2} of ${emails.length}`} id={`${id}-${index + 1}`} />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function EmailBlock({ email, heading, id }: { email: { to: string | null; subject: string | null; body: string | null }; heading: string; id: string }) {
  return (
    <section aria-labelledby={`email-heading-${id}`} className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-0)] p-4">
      <h4 id={`email-heading-${id}`} className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">{heading}</h4>
      <dl className="mt-2 space-y-1 text-sm">
        <div className="flex gap-2"><dt className="w-16 shrink-0 text-[var(--text-muted)]">To</dt><dd className="min-w-0 break-words font-medium text-[var(--text-primary)]">{email.to ?? "No address on this message"}</dd></div>
        <div className="flex gap-2"><dt className="w-16 shrink-0 text-[var(--text-muted)]">Subject</dt><dd className="min-w-0 break-words text-[var(--text-primary)]">{email.subject ?? "No subject"}</dd></div>
      </dl>
      {email.body ? <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--text-secondary)]">{email.body}</p> : null}
    </section>
  );
}

/** How long a decision has been waiting, with a note once it is old enough that the facts may have changed. */
export function ApprovalAgeNote({ createdAt, observedAt, email = true, approved = false }: {
  createdAt: string; observedAt: string; email?: boolean; approved?: boolean;
}) {
  const age = approvalAge(createdAt, observedAt);
  if (!age) return null;
  const reminder = approved ? "Check the details before you carry it out."
    : email ? "Check the message before you approve." : "Check the details before you approve.";
  return (
    <p className={`mt-2 text-xs ${age.stale ? "font-medium text-amber-200" : "text-[var(--text-muted)]"}`} data-testid="approval-age">
      {`${age.label}.${age.stale ? ` Dates, rules or venue details may have changed. ${reminder}` : ""}`}
    </p>
  );
}
