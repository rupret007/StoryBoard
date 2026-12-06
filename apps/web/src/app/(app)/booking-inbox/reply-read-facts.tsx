import type { BookingReply } from "@/lib/types";

type ReadReply = Pick<BookingReply, "summary" | "confidence" | "proposedDate" | "proposedFeeMinor" | "proposedCurrency" | "materialConditions" | "questions" | "analysisMode" | "evidence" | "intent"> & {
  contactName?: string | null;
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 10) : [];

/** A stored date (noon UTC from the rules read, or a model's timestamp) as the day it names. */
export function replyDayLabel(value: string | null | undefined) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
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
 * lays out the hold that would follow; nothing is held from here.
 */
export function ReplyReadFacts({ reply, id }: { reply: ReadReply; id: string }) {
  if (!reply.summary) return null;
  const rules = reply.analysisMode === "rules";
  const logged = reply.analysisMode === "logged";
  const heading = rules ? "Read by StoryBoard's rules" : logged ? "Logged by hand" : "AI summary";
  const day = replyDayLabel(reply.proposedDate);
  const money = replyMoneyLabel(reply.proposedFeeMinor, reply.proposedCurrency);
  const questions = strings(reply.questions);
  const reasons = strings(reply.evidence);
  const facts: Array<[string, string]> = [];
  if (day) facts.push(["Date", day]);
  if (money) facts.push(["Money", money]);
  if (reply.materialConditions) facts.push(["Deal in their words", reply.materialConditions]);
  const holdLike = Boolean(day) && (reply.intent === "interested" || reply.intent === "offer");
  return (
    <section aria-labelledby={`reply-read-${id}`} className="mt-4 rounded-lg border border-[var(--border)] p-3" data-testid={`reply-read-${id}`}>
      <h3 id={`reply-read-${id}`} className="text-sm font-medium">{heading}</h3>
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
          <p className="font-medium text-[var(--text-primary)]">{`Proposed hold: ${day}`}</p>
          <ul className="mt-1 space-y-0.5 text-[var(--text-secondary)]">
            <li>{`Pay: ${money ?? (reply.materialConditions ? "door deal, see above" : "not named yet; ask them")}`}</li>
            <li>Load-in: not named yet; ask them</li>
            <li>{`Contact: ${reply.contactName?.trim() || "the person who replied"}`}</li>
          </ul>
          <p className="mt-1 text-xs text-[var(--text-muted)]">Nothing is held yet. Apply the reviewed terms, check both bands' calendars, then place the hold on the booking.</p>
        </div>
      ) : null}
      {reasons.length ? (
        <details className="mt-2 text-xs text-[var(--text-muted)]">
          <summary className="cursor-pointer">Why it was read this way</summary>
          <ul className="mt-1 list-disc pl-5">
            {reasons.map((reason, index) => <li key={`r-${index}`}>{reason}</li>)}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
