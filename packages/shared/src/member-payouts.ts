import { z } from "zod";

/**
 * Per-member payout record: the band notes that it paid a member their share
 * of a finalized settlement. StoryBoard records it; it never moves money.
 */
export const MEMBER_PAYOUT_METHODS = ["cash", "bank_transfer", "payment_app", "check", "other"] as const;
export type MemberPayoutMethod = (typeof MEMBER_PAYOUT_METHODS)[number];

export const MEMBER_PAYOUT_METHOD_LABELS: Record<MemberPayoutMethod, string> = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  payment_app: "Payment app",
  check: "Check",
  other: "Other"
};

export const memberPayoutRecordSchema = z
  .object({
    paidOn: z.iso.date(),
    method: z.enum(MEMBER_PAYOUT_METHODS),
    note: z.string().trim().max(200).nullable().optional()
  })
  .strict();

export type MemberPayoutRecordInput = z.infer<typeof memberPayoutRecordSchema>;

/** Why a payout date cannot be recorded, or null. Dates are YYYY-MM-DD in the band's time zone. */
export function memberPayoutDateProblem(paidOn: string, today: string, finalizedOn: string | null): string | null {
  if (paidOn > today) return "A payout cannot be dated in the future.";
  if (finalizedOn && paidOn < finalizedOn) return "A payout cannot be dated before the settlement was finalized.";
  return null;
}
