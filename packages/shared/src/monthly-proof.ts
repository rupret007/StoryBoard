export const ANONYMIZED_PROOF_STATUS = "draft" as const;

export type MonthlyWhatWorkedNumbers = {
  month: string;
  pitchesSent: number;
  repliesReceived: number;
  showsBooked: number;
  settlementNetMinor: number | null;
  payoutsMinor: number | null;
  currency: string;
};

export type AnonymizedProofDraft = {
  status: typeof ANONYMIZED_PROOF_STATUS;
  pendingOwnerApproval: true;
  published: false;
  month: string;
  snippet: string;
};

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Drop identity strings and emails from a proof snippet. Empty tokens are ignored. */
export function stripProofIdentity(text: string, forbidden: readonly string[] = []): string {
  let next = text.replace(EMAIL_PATTERN, "[redacted]");
  const tokens = [...new Set(forbidden.map((value) => value.trim()).filter((value) => value.length >= 2))]
    .sort((a, b) => b.length - a.length);
  for (const token of tokens) {
    next = next.replace(new RegExp(escapeRegExp(token), "gi"), "[redacted]");
  }
  return next;
}

export function proofContainsIdentity(text: string, forbidden: readonly string[] = []): boolean {
  if (EMAIL_PATTERN.test(text)) {
    EMAIL_PATTERN.lastIndex = 0;
    return true;
  }
  EMAIL_PATTERN.lastIndex = 0;
  return forbidden.some((value) => {
    const token = value.trim();
    return token.length >= 2 && new RegExp(escapeRegExp(token), "i").test(text);
  });
}

function moneyLine(label: string, minor: number | null, currency: string): string | null {
  if (minor == null) return null;
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const major = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, "0");
  return `${label}: ${sign}${currency} ${major}.${cents}`;
}

/** Counts only. Never interpolates band, member, venue, or email strings. */
export function buildAnonymizedProofSnippet(
  numbers: MonthlyWhatWorkedNumbers,
  forbidden: readonly string[] = []
): string {
  const lines = [
    "Draft anonymized proof. Pending owner approval. Not published.",
    `Month: ${numbers.month}`,
    `Pitches sent: ${numbers.pitchesSent}`,
    `Replies received: ${numbers.repliesReceived}`,
    `Shows booked: ${numbers.showsBooked}`
  ];
  const settlement = moneyLine("Settlement net", numbers.settlementNetMinor, numbers.currency);
  const payouts = moneyLine("Payouts recorded", numbers.payoutsMinor, numbers.currency);
  if (settlement) lines.push(settlement);
  if (payouts) lines.push(payouts);
  return stripProofIdentity(lines.join("\n"), forbidden);
}

export function draftAnonymizedProof(
  numbers: MonthlyWhatWorkedNumbers,
  forbidden: readonly string[] = []
): AnonymizedProofDraft {
  const snippet = buildAnonymizedProofSnippet(numbers, forbidden);
  if (proofContainsIdentity(snippet, forbidden)) {
    throw new Error("Anonymized proof still contained identity strings.");
  }
  return {
    status: ANONYMIZED_PROOF_STATUS,
    pendingOwnerApproval: true,
    published: false,
    month: numbers.month,
    snippet
  };
}
