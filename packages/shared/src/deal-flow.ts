/**
 * Offer to deal: pure helpers for turning a venue's offer into a deal,
 * countering it and accepting it. The API feeds them stored rows.
 *
 * Nothing here sends. Every message to a venue (a counter, an acceptance) is
 * prepared as an approval that a person reviews, edits and runs.
 */
import { z } from "zod";

export const OPEN_DEAL_STATUSES = ["draft", "proposed", "negotiating"] as const;
export type OpenDealStatus = (typeof OPEN_DEAL_STATUSES)[number];
export type DealStatusValue = OpenDealStatus | "accepted" | "declined" | "cancelled" | "completed";

export function isOpenDealStatus(status: string): status is OpenDealStatus {
  return (OPEN_DEAL_STATUSES as readonly string[]).includes(status);
}

/** Task source keys are unique per band, so a retried step never makes a second task. */
export const DEAL_FLOW_TASK_PREFIX = "deal-flow:";
export function dealTaskKey(dealId: string, key: string) {
  return `${DEAL_FLOW_TASK_PREFIX}${dealId}:${key}`;
}

/** Made when an offer becomes a deal. Offsets are days from now. */
export const DEAL_REVIEW_TASKS = [
  ["review", "Review the offer terms", 1],
  ["decide", "Decide: accept, counter or pass", 2]
] as const;

/** Made when the band accepts. The show checklist (advance, setlist, settlement) comes from "Booked it". */
export const DEAL_ACCEPTED_TASKS = [
  ["agreement", "Get the agreement reviewed and signed", 3]
] as const;
export const DEAL_DEPOSIT_TASK = ["deposit", "Check the deposit arrived"] as const;

const MAX_MINOR = 2_147_483_647;
const draftText = {
  reviewedReplyId: z.string().min(1).max(200).optional(),
  subject: z.string().trim().min(1).max(300).optional(),
  body: z.string().trim().min(1).max(20_000).optional()
};
const bothOrNeither = (value: { subject?: string | undefined; body?: string | undefined }) => Boolean(value.subject) === Boolean(value.body);

export const dealStartSchema = z.object({
  replyId: z.string().trim().min(1).optional(),
  opportunityId: z.string().trim().min(1).optional()
}).strict().refine((value) => Boolean(value.replyId) !== Boolean(value.opportunityId), {
  message: "Start a deal from one reply or one booking"
});

export const dealCounterSchema = z.object({
  feeMinor: z.number().int().min(0).max(MAX_MINOR).optional(),
  date: z.iso.date().optional(),
  note: z.string().trim().min(1).max(2000).optional(),
  ...draftText
}).strict()
  .refine((value) => value.feeMinor !== undefined || Boolean(value.date) || Boolean(value.note), { message: "Give a fee, a date or a note to counter with" })
  .refine(bothOrNeither, { message: "Send both subject and body, or neither" });

export const dealAcceptSchema = z.object({
  /** "their_offer": the venue's terms as offered. "our_counter": the venue said yes to our counter. */
  basis: z.enum(["their_offer", "our_counter"]),
  acknowledgeConflicts: z.boolean().optional(),
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
  ...draftText
}).strict().refine(bothOrNeither, { message: "Send both subject and body, or neither" });

export type DealStartInput = z.infer<typeof dealStartSchema>;
export type DealCounterInput = z.infer<typeof dealCounterSchema>;
export type DealAcceptInput = z.infer<typeof dealAcceptSchema>;

export type DealTerms = { feeMinor: number | null; currency: string; date: string | null };
export type DealCounter = { feeMinor: number | null; date: string | null; note: string | null; approvalId: string; at: string };

/** "2026-03-14" from a stored date (performance dates are stored at noon UTC). */
export function dealDay(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const time = typeof value === "string" ? Date.parse(value.length === 10 ? `${value}T12:00:00.000Z` : value) : value.getTime();
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : null;
}

export function formatDealFee(amountMinor: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);
  } catch {
    return `${currency} ${(amountMinor / 100).toFixed(2)}`;
  }
}

export function formatDealDate(day: string) {
  const time = Date.parse(`${day}T12:00:00.000Z`);
  if (!Number.isFinite(time)) return day;
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(time);
}

/** The terms a deal would be accepted on, or why it cannot be yet. */
export function dealAcceptTerms(
  basis: DealAcceptInput["basis"],
  offer: DealTerms,
  counter: DealCounter | null
): { ok: true; terms: DealTerms } | { ok: false; reason: string } {
  if (basis === "our_counter") {
    if (!counter) return { ok: false, reason: "There is no counter on this deal. Accept their offer instead." };
    const terms = { feeMinor: counter.feeMinor ?? offer.feeMinor, currency: offer.currency, date: counter.date ?? offer.date };
    return terms.date ? { ok: true, terms } : { ok: false, reason: "Add the show date before accepting." };
  }
  return offer.date ? { ok: true, terms: offer } : { ok: false, reason: "Add the show date before accepting." };
}

export function dealNextStep(status: string, counterWaiting = false) {
  if (status === "negotiating") {
    return counterWaiting
      ? "Your counter is waiting in Approvals. Nothing goes out until you approve it."
      : "Waiting on the venue's answer to your counter. Accept when they say yes.";
  }
  if (isOpenDealStatus(status)) return "Accept, counter or pass.";
  if (status === "accepted") return "Booked. Work through the show checklist.";
  return "Closed. Nothing more to do here.";
}

type DraftContext = { contactName: string | null; artistName: string; subject: string | null };

function replySubject(subject: string | null, artistName: string) {
  if (!subject) return `${artistName} booking`;
  return /^re:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`;
}

function greeting(contactName: string | null) {
  const first = contactName?.trim().split(/\s+/)[0];
  return `Hi ${first || "there"},`;
}

/** A starter counter for a person to edit in Approvals. Plain, short, no pressure. */
export function dealCounterDraft(
  context: DraftContext,
  offer: DealTerms,
  counter: { feeMinor?: number | undefined; date?: string | undefined; note?: string | undefined }
) {
  const asks: string[] = [];
  if (counter.feeMinor !== undefined) {
    const offered = offer.feeMinor !== null ? ` rather than ${formatDealFee(offer.feeMinor, offer.currency)}` : "";
    asks.push(`Could we settle on ${formatDealFee(counter.feeMinor, offer.currency)}${offered}?`);
  }
  if (counter.date) asks.push(`Would ${formatDealDate(counter.date)} work for you?`);
  const lines = [
    greeting(context.contactName),
    "",
    `Thanks for the offer for ${context.artistName}. ${asks.join(" ")}`.trim(),
    ...(counter.note ? ["", counter.note] : []),
    "",
    "Let us know what works for you.",
    "",
    "Thanks,",
    context.artistName
  ];
  return { subject: replySubject(context.subject, context.artistName), body: lines.join("\n") };
}

/** A starter acceptance for a person to edit in Approvals. */
export function dealAcceptDraft(context: DraftContext, terms: DealTerms) {
  const when = terms.date ? ` for ${formatDealDate(terms.date)}` : "";
  const fee = terms.feeMinor !== null ? ` at ${formatDealFee(terms.feeMinor, terms.currency)}` : "";
  const lines = [
    greeting(context.contactName),
    "",
    `Thanks. ${context.artistName} is glad to confirm the show${when}${fee}.`,
    "Please send load-in, set times and the rest of the advance when you can.",
    "",
    "Thanks,",
    context.artistName
  ];
  return { subject: replySubject(context.subject, context.artistName), body: lines.join("\n") };
}
