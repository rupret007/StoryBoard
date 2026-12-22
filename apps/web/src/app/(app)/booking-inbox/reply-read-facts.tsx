import { bookingReplyCanAdvance, zonedDay } from "@storyboard/shared";
import type { BookingReply } from "@/lib/types";

type ReadReply = Pick<BookingReply, "summary" | "confidence" | "proposedDate" | "proposedDates" | "proposedFeeMinor" | "proposedCurrency" | "materialConditions" | "questions" | "analysisMode" | "evidence" | "intent"> & {
  contactName?: string | null;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Every offered date on the reply as YYYY-MM-DD, deduplicated and in the order the reader found them. */
export function replyOfferedDates(reply: Pick<ReadReply, "proposedDates" | "proposedDate">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const list = Array.isArray(reply.proposedDates) ? reply.proposedDates : [];
  for (const entry of list) {
    const day = typeof entry === "string" && ISO_DAY.test(entry) ? entry : null;
    if (day && !seen.has(day)) { seen.add(day); out.push(day); }
  }
  if (!out.length && reply.proposedDate) {
    const day = String(reply.proposedDate).slice(0, 10);
    if (ISO_DAY.test(day)) out.push(day);
  }
  return out;
}

export function replyDayOnlyLabel(iso: string) {
  return new Date(`${iso}T12:00:00.000Z`).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC"
  });
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 10) : [];

/** A stored date (noon UTC from the rules read, or a model's timestamp) as the day it names. */
export function replyDayLabel(value: string | null | undefined) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** A week from the band's calendar day, never after the show date. Central when no zone is recorded. */
export function replyHoldExpiresOn(showDate: string, holdExpiresOn: string | undefined, now: Date, timeZone?: string | null) {
  const today = zonedDay(now, timeZone);
  const soon = today
    ? new Date(Date.parse(`${today}T00:00:00.000Z`) + 7 * 86_400_000).toISOString().slice(0, 10)
    : showDate;
  return holdExpiresOn && holdExpiresOn <= showDate ? holdExpiresOn : (soon <= showDate ? soon : showDate);
}

export function replyMoneyLabel(minor: number | null | undefined, currency: string | null | undefined) {
  if (minor == null || !Number.isFinite(minor)) return null;
  const code = (currency ?? "USD").toUpperCase();
  const amount = (minor / 100).toLocaleString("en-US", { minimumFractionDigits: minor % 100 ? 2 : 0 });
  return code === "USD" ? `$${amount}` : `${amount} ${code}`;
}

/**
 * What was read from one reply: who read it (rules or the model), what it
 * says, the facts pulled out, and why. For a yes or an offered date it also
 * lays out the hold that would follow and, when the reply is linked to a
 * booking, a one-tap "Hold this date" per offered date.
 */
export function ReplyReadFacts({ reply, id, canHold, onHold, busy, holdExpiresOn }: {
  reply: ReadReply;
  id: string;
  /** True only when the reply has a linked opportunity and the viewer can mutate. */
  canHold?: boolean;
  /** Called with the chosen YYYY-MM-DD date and the hold's last day. */
  onHold?: (date: string, expiresOn: string) => void;
  busy?: string | null;
  /** The hold's last day; defaults to a week from today but never after the show date. */
  holdExpiresOn?: string;
}) {
  if (!reply.summary) return null;
  const rules = reply.analysisMode === "rules";
  const logged = reply.analysisMode === "logged";
  const heading = rules ? "Read by BandDuder's rules" : logged ? "Logged by hand" : "AI summary";
  const offered = replyOfferedDates(reply);
  const firstOffered = offered[0] ?? null;
  const day = firstOffered ? replyDayOnlyLabel(firstOffered) : replyDayLabel(reply.proposedDate);
  const money = replyMoneyLabel(reply.proposedFeeMinor, reply.proposedCurrency);
  const questions = strings(reply.questions);
  const reasons = strings(reply.evidence);
  const facts: Array<[string, string]> = [];
  if (offered.length > 1) {
    facts.push(["Dates", offered.map(replyDayOnlyLabel).join("; ")]);
  } else if (day) {
    facts.push(["Date", day]);
  }
  if (money) facts.push(["Money", money]);
  if (reply.materialConditions) facts.push(["Deal in their words", reply.materialConditions]);
  const holdLike = Boolean(firstOffered) && bookingReplyCanAdvance(reply.intent);
  const defaultExpiry = (date: string) => replyHoldExpiresOn(date, holdExpiresOn, new Date());
  return (
    <section aria-labelledby={`reply-read-${id}`} className="mt-4 wrap-anywhere rounded-lg border border-[var(--border)] p-3" data-testid={`reply-read-${id}`}>
      <h3 id={`reply-read-${id}`} className={logged ? "sr-only" : "text-sm font-medium"}>{heading}</h3>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">{reply.summary}</p>
      {reply.confidence != null && !logged ? (
        <p className="mt-1 text-xs text-[var(--text-muted)]">{`How sure: ${Math.round(reply.confidence * 100)}%${reply.confidence < 0.6 ? ". Below the line, so read it yourself." : ""}`}</p>
      ) : null}
      {facts.length ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {facts.map(([label, value]) => [
            <dt key={`${label}-t`} className="text-[var(--text-muted)]">{label}</dt>,
            <dd key={`${label}-d`} className="text-[var(--text-primary)]">{value}</dd>
          ])}
        </dl>
      ) : null}
      {questions.length ? (
        <div className="mt-2">
          <p className="text-xs font-medium text-[var(--text-muted)]">{`They asked (${questions.length})`}</p>
          <ul className="mt-1 list-disc pl-5 text-sm text-[var(--text-secondary)]">
            {questions.map((question, index) => <li key={`q-${index}`}>{question}</li>)}
          </ul>
        </div>
      ) : null}
      {holdLike ? (
        <div className="mt-3 rounded-lg bg-[var(--surface-0)] p-3 text-sm" data-testid={`reply-hold-${id}`}>
          <p className="font-medium text-[var(--text-primary)]">{offered.length > 1 ? "Proposed holds, one per offered date" : `Proposed hold: ${day}`}</p>
          <ul className="mt-1 space-y-0.5 text-[var(--text-secondary)]">
            <li>{`Pay: ${money ?? (reply.materialConditions ? "door deal, see above" : "not named yet; ask them")}`}</li>
            <li>Load-in: not named yet; ask them</li>
            <li>{`Contact: ${reply.contactName?.trim() || "the person who replied"}`}</li>
          </ul>
          {canHold && onHold ? (
            <div className="mt-2 flex flex-wrap gap-2" data-testid={`reply-hold-actions-${id}`}>
              {offered.map((date) => (
                <button
                  key={date}
                  type="button"
                  className="sb-btn-secondary min-h-11"
                  disabled={busy !== null && busy !== undefined}
                  onClick={() => onHold(date, defaultExpiry(date))}
                >
                  {`Hold ${replyDayOnlyLabel(date)}`}
                </button>
              ))}
            </div>
          ) : (
            <p className="mt-1 text-xs text-[var(--text-muted)]">Nothing is held yet. Apply the reviewed terms, check both bands' calendars, then place the hold on the booking.</p>
          )}
        </div>
      ) : null}
      {reasons.length ? (
        <details className="mt-2 text-xs text-[var(--text-muted)]">
          <summary className="min-h-11 cursor-pointer content-center">Why it was read this way</summary>
          <ul className="mt-1 list-disc pl-5">
            {reasons.map((reason, index) => <li key={`r-${index}`}>{reason}</li>)}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
