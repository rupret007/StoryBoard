import {
  formatMinorAmount,
  type ProfitRollup,
  type SettlementDealType,
  type ShowDepositStatus,
  type ShowMemberPayouts,
  type ShowMoneySummary
} from "@storyboard/shared";

export type ShowMoneyResponse = {
  event: { id: string; title: string; status: string; startsAt: string | null; updatedAt: string };
  plan: {
    dealType: SettlementDealType | null;
    guaranteeMinor: number | null;
    bonusMinor: number | null;
    doorGrossMinor: number | null;
    doorSplitBasisPoints: number | null;
    agentCommissionBasisPoints: number | null;
    merchHouseCutBasisPoints: number | null;
    depositMinor: number | null;
    depositDueAt: string | null;
    balanceDueAt: string | null;
  };
  summary: ShowMoneySummary;
  currencyReviewMessage: string | null;
  settlementId: string | null;
  payouts: ShowMemberPayouts;
  expenses: { id: string; category: string; description: string; amountMinor: number; currency: string }[];
  members: { id: string; name: string; defaultSplitBasisPoints: number | null }[];
  canInvoice: boolean;
};

export type MoneyRollupResponse = ProfitRollup;

export const moneyText = (minor: number | null, currency: string, unknown = "Not known yet") =>
  minor == null ? unknown : formatMinorAmount(minor, currency);

export const dollarsValue = (minor: number | null) => (minor == null ? "" : (minor / 100).toFixed(2));
export const percentValue = (basisPoints: number | null) => (basisPoints == null ? "" : String(basisPoints / 100));
export const dayValue = (iso: string | null) => iso?.slice(0, 10) ?? "";
/** A plain date is stored as noon UTC so the calendar day never shifts. */
export const noonUtc = (day: string) => `${day}T12:00:00.000Z`;

/** Percent with up to two decimals to basis points; blank is null. */
export function parsePercent(value: string): { ok: true; basisPoints: number | null } | { ok: false; message: string } {
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, basisPoints: null };
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed) || Number(trimmed) > 100) return { ok: false, message: "Enter a percent from 0 to 100." };
  return { ok: true, basisPoints: Math.round(Number(trimmed) * 100) };
}

export const DEPOSIT_BADGES: Record<ShowDepositStatus, { label: string; variant: "neutral" | "success" | "warning" | "danger" }> = {
  none: { label: "No deposit", variant: "neutral" },
  paid: { label: "Received", variant: "success" },
  settled: { label: "Settled", variant: "success" },
  recorded: { label: "Recorded", variant: "warning" },
  partial: { label: "Part received", variant: "warning" },
  due: { label: "Due", variant: "warning" },
  overdue: { label: "Overdue", variant: "danger" }
};
