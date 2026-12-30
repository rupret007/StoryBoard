import { z } from "zod";
import { MONEY_MINOR_MAX } from "./money";
import { OFFER_TRAVEL_CATEGORY } from "./offer-net";
import {
  SETTLEMENT_DEAL_TYPES,
  defaultMemberSplits,
  settlementDealGross,
  type SettlementDealType
} from "./settlement-sheet";
import { SETTLEMENT_SPLIT_BASIS_POINTS, allocateSettlementSplits, equalActiveMemberSplits } from "./settlement-splits";

/**
 * Per-show money: what the deal pays, what was received, what the night cost
 * and what each member's share is. Money is integer cents throughout. Every
 * function is pure and records only: nothing here moves or requests money.
 */
export const SHOW_EXPENSE_CATEGORIES = ["gas", "food", "gear", "merch_cost", "other"] as const;
export type ShowExpenseCategory = (typeof SHOW_EXPENSE_CATEGORIES)[number];

export const SHOW_EXPENSE_CATEGORY_LABELS: Record<ShowExpenseCategory, string> = {
  gas: "Gas and travel",
  food: "Food",
  gear: "Gear",
  merch_cost: "Merch cost",
  other: "Other"
};

/** Older expense rows hold free text; sort them into the five buckets without rewriting them. */
export function showExpenseBucket(category: string): ShowExpenseCategory {
  const value = category.trim().toLowerCase();
  if ((SHOW_EXPENSE_CATEGORIES as readonly string[]).includes(value)) return value as ShowExpenseCategory;
  if (/merch/.test(value)) return "merch_cost";
  if (OFFER_TRAVEL_CATEGORY.test(value)) return "gas";
  if (/food|meal|per[\s_-]?diem/.test(value)) return "food";
  if (/gear|equipment|strings|backline/.test(value)) return "gear";
  return "other";
}

/** A basis-point deduction, rounded half up to the cent. Integer math only. */
export function basisPointsOfMinor(amountMinor: number, basisPoints: number): number {
  return Math.floor((amountMinor * basisPoints + SETTLEMENT_SPLIT_BASIS_POINTS / 2) / SETTLEMENT_SPLIT_BASIS_POINTS);
}

/** The UTC calendar day (yyyy-mm-dd) a date was recorded as, or null. */
export function moneyDay(value: Date | null): string | null {
  return value && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null;
}

export type ShowMoneyMissing = "deal_type" | "guarantee" | "door_split" | "expected_door" | "total_too_large";

export const SHOW_MONEY_MISSING_COPY: Record<ShowMoneyMissing, string> = {
  deal_type: "Choose the deal type to see profit.",
  guarantee: "Add the guarantee to see profit.",
  door_split: "Add the band's share of the door to see profit.",
  expected_door: "Add the expected door take to see profit.",
  total_too_large: "The deal total is larger than BandDuder can record."
};

export type ShowMoneyInput = {
  currency: string;
  /** A saved, non-voided settlement. Its figures win over the pre-show plan. */
  settled: {
    status: "draft" | "ready" | "finalized" | "voided";
    grossMinor: number;
    merchAppliedMinor: number;
    depositReceivedMinor: number | null;
  } | null;
  plan: {
    dealType: SettlementDealType | null;
    guaranteeMinor: number | null;
    bonusMinor: number | null;
    /** Expected door take, used only to project before the night. */
    doorGrossMinor: number | null;
    doorSplitBasisPoints: number | null;
  };
  /** Recorded merch sales for this show, used until a settlement says otherwise. */
  merchGrossMinor: number | null;
  expenses: readonly { category: string; amountMinor: number; currency: string }[];
  agentCommissionBasisPoints: number | null;
  merchHouseCutBasisPoints: number | null;
  deposit: {
    dueMinor: number | null;
    dueAt: Date | null;
    receivedMinor: number | null;
    receivedAt: Date | null;
    /** A person finished the deal's "check the deposit arrived" task, with or without a receipt here. */
    checkedOff?: boolean;
    parts?: readonly { minor: number | null; dueAt: Date | null; checkedOff: boolean }[];
  };
  balance: { dueAt: Date | null; receivedMinor: number | null; receivedAt: Date | null };
  showDate: Date | null;
};

/** "settled" means squared up with no receipt here; "recorded" means a receipt against no agreed amount. */
export type ShowDepositStatus = "none" | "paid" | "settled" | "recorded" | "partial" | "due" | "overdue";
export type ShowBalanceStatus = "none" | "paid" | "settled" | "due" | "overdue";

export type ShowMoneySummary = {
  currency: string;
  basis: "settled" | "projected" | "incomplete";
  finalized: boolean;
  missing: ShowMoneyMissing[];
  /** What the deal pays the band, before merch. This is what the buyer owes. */
  dealGrossMinor: number | null;
  versusPaid: "guarantee" | "door" | null;
  merchGrossMinor: number;
  grossMinor: number | null;
  expensesByCategory: Record<ShowExpenseCategory, number>;
  expenseTotalMinor: number;
  otherCurrencyExpenseCount: number;
  agentCommissionMinor: number | null;
  merchHouseCutMinor: number;
  splitsTotalMinor: number | null;
  /** Gross less expenses, commission and house cut. May be negative. Null when gross is unknown. */
  profitMinor: number | null;
  deposit: {
    dueMinor: number | null;
    dueOn: string | null;
    receivedMinor: number;
    receivedOn: string | null;
    outstandingMinor: number | null;
    /** All open deposits before today, excluding future and undated amounts. */
    overdueMinor: number | null;
    separateDates: boolean;
    /** The agreed deposit counted as collected because its task is done and no receipt is recorded. */
    checkedOffMinor: number;
    status: ShowDepositStatus;
  };
  balance: {
    /** Deal pay still to collect after the deposit and any balance received. */
    dueMinor: number | null;
    dueOn: string | null;
    receivedMinor: number;
    receivedOn: string | null;
    overpaidMinor: number;
    status: ShowBalanceStatus;
  };
};

function dealFromPlan(input: ShowMoneyInput): { dealGrossMinor: number | null; versusPaid: "guarantee" | "door" | null; missing: ShowMoneyMissing[] } {
  const { dealType, guaranteeMinor, bonusMinor, doorGrossMinor, doorSplitBasisPoints } = input.plan;
  if (!dealType) return { dealGrossMinor: null, versusPaid: null, missing: ["deal_type"] };
  const missing: ShowMoneyMissing[] = [];
  if (dealType !== "door_split" && guaranteeMinor == null) missing.push("guarantee");
  if (dealType !== "guarantee") {
    if (doorSplitBasisPoints == null) missing.push("door_split");
    if (doorGrossMinor == null) missing.push("expected_door");
  }
  if (missing.length) return { dealGrossMinor: null, versusPaid: null, missing };
  const result = settlementDealGross({
    type: dealType, guaranteeMinor, bonusMinor, doorGrossMinor, doorCostsMinor: null, doorSplitBasisPoints
  });
  return result.ok
    ? { dealGrossMinor: result.dealGrossMinor, versusPaid: result.versusPaid, missing }
    : { dealGrossMinor: null, versusPaid: null, missing: ["total_too_large"] };
}

/** A show receipt covers checked tasks first, then the oldest deposits. */
function openDepositDates(parts: NonNullable<ShowMoneyInput["deposit"]["parts"]>, received: number, outstanding: number, today: string) {
  const dated = parts.filter((part) => !part.checkedOff && part.dueAt && part.minor !== 0)
    .sort((a, b) => +a.dueAt! - +b.dueAt!);
  let dueOn: string | null = null;
  let overdueMinor = 0;
  for (const part of dated) {
    // A date alone warrants a reminder, but cannot consume a receipt or add to the late amount.
    const covered = Math.min(received, part.minor ?? 0);
    received -= covered;
    if (covered === part.minor) continue;
    const day = moneyDay(part.dueAt)!;
    dueOn ??= day;
    if (day >= today) break;
    if (part.minor != null) overdueMinor += part.minor - covered;
  }
  return { dueOn, overdueMinor: overdueMinor > 0 ? Math.min(overdueMinor, outstanding) : null };
}

/** A blank draft must not hide the booked plan. A finalized settlement always counts. */
export function settlementHasFigures(settlement: { status: string; grossMinor: number; merchAppliedMinor: number }): boolean {
  return settlement.status === "finalized" || settlement.grossMinor > 0 || settlement.merchAppliedMinor > 0;
}

export function showMoneySummary(input: ShowMoneyInput, now: Date): ShowMoneySummary {
  const currency = input.currency.toUpperCase();
  const settled = input.settled && input.settled.status !== "voided" ? input.settled : null;
  const finalized = settled?.status === "finalized";

  const figures = settled && settlementHasFigures(settled) ? settled : null;

  const planned = figures ? null : dealFromPlan(input);
  const merchGrossMinor = figures ? figures.merchAppliedMinor : input.merchGrossMinor ?? 0;
  const dealGrossMinor = figures ? Math.max(0, figures.grossMinor - figures.merchAppliedMinor) : planned!.dealGrossMinor;
  const grossMinor = figures ? figures.grossMinor : dealGrossMinor == null ? null : dealGrossMinor + merchGrossMinor;

  const expensesByCategory: Record<ShowExpenseCategory, number> = { gas: 0, food: 0, gear: 0, merch_cost: 0, other: 0 };
  let expenseTotalMinor = 0;
  let otherCurrencyExpenseCount = 0;
  for (const expense of input.expenses) {
    if (expense.currency.toUpperCase() !== currency) { otherCurrencyExpenseCount += 1; continue; }
    expensesByCategory[showExpenseBucket(expense.category)] += expense.amountMinor;
    expenseTotalMinor += expense.amountMinor;
  }

  const agentCommissionMinor = dealGrossMinor == null ? null : basisPointsOfMinor(dealGrossMinor, input.agentCommissionBasisPoints ?? 0);
  const merchHouseCutMinor = basisPointsOfMinor(merchGrossMinor, input.merchHouseCutBasisPoints ?? 0);
  const splitsTotalMinor = agentCommissionMinor == null ? null : agentCommissionMinor + merchHouseCutMinor;
  const profitMinor = grossMinor == null || splitsTotalMinor == null ? null : grossMinor - expenseTotalMinor - splitsTotalMinor;

  const today = moneyDay(now)!;
  const depositDueMinor = input.deposit.dueMinor;
  let depositDueOn = moneyDay(input.deposit.dueAt);
  const depositReceived = input.deposit.receivedMinor ?? settled?.depositReceivedMinor ?? 0;
  const depositExpected = depositDueMinor != null ? depositDueMinor > 0 : depositDueOn != null;
  const checkedOff = input.deposit.checkedOff === true;
  const parts = input.deposit.parts;
  // Covering the known total cannot settle a separately dated deposit with no agreed amount.
  const openUnknown = !depositDueOn && parts?.some((part) => !part.checkedOff && part.dueAt && part.minor == null);
  let depositStatus: ShowDepositStatus;
  let depositOutstanding: number | null = null;
  let depositCheckedOff = 0;
  let overdueMinor: number | null = null;
  if (depositExpected && depositReceived > 0 && depositDueMinor != null && depositReceived >= depositDueMinor && !openUnknown) {
    depositStatus = "paid";
    depositOutstanding = 0;
  } else if (depositReceived > 0 && depositDueMinor == null) {
    // With no agreed amount, only a person can say a receipt covers it.
    depositStatus = checkedOff ? "paid" : "recorded";
  } else if (!depositExpected) {
    depositStatus = depositReceived > 0 ? "paid" : "none";
  } else if (checkedOff && depositReceived === 0) {
    depositStatus = "settled";
    depositOutstanding = 0;
    depositCheckedOff = depositDueMinor ?? 0;
  } else {
    const finished = parts?.reduce((sum, part) => sum + (part.checkedOff ? part.minor ?? 0 : 0), 0) ?? 0;
    if (!depositReceived) depositCheckedOff = Math.min(depositDueMinor ?? 0, finished);
    depositOutstanding = depositDueMinor == null ? null : Math.max(0, depositDueMinor - depositReceived - depositCheckedOff);
    if (parts && !depositDueOn && depositOutstanding != null) {
      const open = openDepositDates(parts, Math.max(0, depositReceived - finished), depositOutstanding, today);
      depositDueOn = open.dueOn;
      overdueMinor = open.overdueMinor;
    } else {
      overdueMinor = depositOutstanding;
    }
    // A checked-off task is never overdue, though a short receipt still shows as short.
    depositStatus = !checkedOff && depositDueOn && depositDueOn < today ? "overdue" : depositReceived + depositCheckedOff > 0 ? "partial" : "due";
  }

  const balanceReceived = input.balance.receivedMinor ?? 0;
  const balanceDueOn = moneyDay(input.balance.dueAt) ?? moneyDay(input.showDate);
  const collected = depositReceived + depositCheckedOff + balanceReceived;
  const balanceDueMinor = dealGrossMinor == null ? null : finalized ? 0 : Math.max(0, dealGrossMinor - collected);
  const balanceStatus: ShowBalanceStatus =
    dealGrossMinor == null || dealGrossMinor === 0 ? "none"
      // Say "settled" when only the finalized settlement squares it, not a receipt.
      : balanceDueMinor === 0 ? (finalized && balanceReceived === 0 && collected < dealGrossMinor ? "settled" : "paid")
        : balanceDueOn && balanceDueOn < today ? "overdue" : "due";

  return {
    currency,
    basis: figures ? "settled" : grossMinor == null ? "incomplete" : "projected",
    finalized,
    missing: planned?.missing ?? [],
    dealGrossMinor,
    versusPaid: planned?.versusPaid ?? null,
    merchGrossMinor,
    grossMinor,
    expensesByCategory,
    expenseTotalMinor,
    otherCurrencyExpenseCount,
    agentCommissionMinor,
    merchHouseCutMinor,
    splitsTotalMinor,
    profitMinor,
    deposit: {
      dueMinor: depositDueMinor,
      dueOn: depositDueOn,
      receivedMinor: depositReceived,
      receivedOn: moneyDay(input.deposit.receivedAt),
      outstandingMinor: depositOutstanding,
      separateDates: Boolean(input.deposit.parts && !input.deposit.dueAt),
      overdueMinor: depositStatus === "overdue" ? overdueMinor : null,
      checkedOffMinor: depositCheckedOff,
      status: depositStatus
    },
    balance: {
      dueMinor: balanceDueMinor,
      dueOn: balanceDueOn,
      receivedMinor: balanceReceived,
      receivedOn: moneyDay(input.balance.receivedAt),
      overpaidMinor: dealGrossMinor == null ? 0 : Math.max(0, collected - dealGrossMinor),
      status: balanceStatus
    }
  };
}

export type ShowPayoutSource = "settlement" | "member_defaults" | "equal";

export type ShowMemberPayout = { bandMemberId: string; name: string; basisPoints: number; amountMinor: number | null };

export type ShowMemberPayouts = {
  source: ShowPayoutSource | null;
  payouts: ShowMemberPayout[];
  /** How far the show is under water. Nobody's share goes negative. */
  shortfallMinor: number;
  reason: string | null;
};

/** Saved settlement splits win, then member defaults that total 100%, then equal shares. */
export function showMemberPayouts(input: {
  profitMinor: number | null;
  members: readonly { id: string; name: string; active: boolean; defaultSplitBasisPoints: number | null }[];
  settlementSplits?: readonly { bandMemberId: string; basisPoints: number }[];
}): ShowMemberPayouts {
  let source: ShowPayoutSource;
  let specs: { bandMemberId: string; basisPoints: number }[];
  const defaults = defaultMemberSplits(input.members);
  if (input.settlementSplits?.length) {
    source = "settlement";
    specs = input.settlementSplits.map(({ bandMemberId, basisPoints }) => ({ bandMemberId, basisPoints }));
  } else if (defaults.ok) {
    source = "member_defaults";
    specs = defaults.splits;
  } else {
    source = "equal";
    specs = equalActiveMemberSplits([...input.members]);
  }
  const shortfallMinor = input.profitMinor != null && input.profitMinor < 0 ? -input.profitMinor : 0;
  if (!specs.length) return { source: null, payouts: [], shortfallMinor, reason: "Add active band members to see each share." };
  const names = new Map(input.members.map((member) => [member.id, member.name]));
  const amounts = input.profitMinor == null ? null : allocateSettlementSplits(Math.max(0, input.profitMinor), specs);
  return {
    source,
    payouts: specs.map((spec, index) => ({
      ...spec,
      name: names.get(spec.bandMemberId) ?? "Former member",
      amountMinor: amounts ? amounts[index]!.amountMinor : null
    })),
    shortfallMinor,
    // Say so when saved shares exist but were passed over for not totalling 100%.
    reason: source === "equal" && !defaults.ok && input.members.some((member) => member.active && (member.defaultSplitBasisPoints ?? 0) > 0)
      ? "Saved member shares do not total 100%, so this is an equal split."
      : null
  };
}

const minor = z.number().int().min(0).max(MONEY_MINOR_MAX);
const basisPoints = z.number().int().min(0).max(SETTLEMENT_SPLIT_BASIS_POINTS);
const instant = z.iso.datetime({ offset: true });

export const showMoneyPatchSchema = z
  .object({
    expectedUpdatedAt: instant,
    dealType: z.enum(SETTLEMENT_DEAL_TYPES).nullable().optional(),
    guaranteeMinor: minor.nullable().optional(),
    bonusMinor: minor.nullable().optional(),
    expectedDoorGrossMinor: minor.nullable().optional(),
    doorSplitBasisPoints: basisPoints.nullable().optional(),
    agentCommissionBasisPoints: basisPoints.nullable().optional(),
    merchHouseCutBasisPoints: basisPoints.nullable().optional(),
    depositMinor: minor.nullable().optional(),
    depositDueAt: instant.nullable().optional(),
    depositReceivedMinor: minor.nullable().optional(),
    depositReceivedAt: instant.nullable().optional(),
    balanceDueAt: instant.nullable().optional(),
    balanceReceivedMinor: minor.nullable().optional(),
    balanceReceivedAt: instant.nullable().optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (Object.keys(value).length < 2) ctx.addIssue({ code: "custom", message: "Change at least one money field." });
    for (const kind of ["deposit", "balance"] as const) {
      const amount = value[`${kind}ReceivedMinor`];
      const at = value[`${kind}ReceivedAt`];
      if (amount === undefined && at === undefined) continue;
      // A receipt is an amount and a date together, or both cleared.
      const recorded = typeof amount === "number" && amount > 0 && typeof at === "string";
      if (!recorded && !(amount === null && at === null)) {
        ctx.addIssue({ code: "custom", path: [`${kind}ReceivedMinor`], message: "Record what was received and the date together." });
      }
    }
  });

export type ShowMoneyPatchInput = z.infer<typeof showMoneyPatchSchema>;

/** Every active member's share of a show's profit, totalling exactly 100%. */
export const memberSharesSchema = z
  .object({
    shares: z.array(z.object({ bandMemberId: z.string().trim().min(1).max(128), basisPoints }).strict()).min(1).max(50)
  })
  .strict()
  .superRefine(({ shares }, ctx) => {
    if (new Set(shares.map((share) => share.bandMemberId)).size !== shares.length) {
      ctx.addIssue({ code: "custom", path: ["shares"], message: "A member may appear only once." });
    }
    if (shares.reduce((sum, share) => sum + share.basisPoints, 0) !== SETTLEMENT_SPLIT_BASIS_POINTS) {
      ctx.addIssue({ code: "custom", path: ["shares"], message: "Member shares must total 100%." });
    }
  });

export type MemberSharesInput = z.infer<typeof memberSharesSchema>;

export type ProfitRollupRow = {
  eventId: string;
  title: string;
  showDate: string | null;
  summary: ShowMoneySummary;
};

export type ProfitRollup = {
  month: string;
  currency: string;
  shows: { eventId: string; title: string; showDate: string | null; currency: string; basis: ShowMoneySummary["basis"]; profitMinor: number | null; upcoming: boolean }[];
  grossMinor: number;
  expenseMinor: number;
  splitsMinor: number;
  profitMinor: number;
  incompleteCount: number;
  otherCurrencyCount: number;
  upcomingCount: number;
};

/**
 * Totals cover shows with a known profit in one currency, up to `through`
 * (yyyy-mm-dd) for month-to-date. Upcoming, incomplete and other-currency shows
 * are listed and counted, never added as zero.
 */
export function profitRollup(rows: readonly ProfitRollupRow[], month: string, currency: string, through = "9999-12-31"): ProfitRollup {
  const inMonth = rows
    .filter((row) => row.showDate?.slice(0, 7) === month)
    .sort((a, b) => (a.showDate ?? "").localeCompare(b.showDate ?? "") || a.eventId.localeCompare(b.eventId));
  const total: ProfitRollup = {
    month, currency, shows: [], grossMinor: 0, expenseMinor: 0, splitsMinor: 0, profitMinor: 0, incompleteCount: 0, otherCurrencyCount: 0, upcomingCount: 0
  };
  for (const { eventId, title, showDate, summary } of inMonth) {
    const upcoming = (showDate?.slice(0, 10) ?? "") > through;
    total.shows.push({ eventId, title, showDate, currency: summary.currency, basis: summary.basis, profitMinor: summary.profitMinor, upcoming });
    if (upcoming) { total.upcomingCount += 1; continue; }
    if (summary.currency !== currency) { total.otherCurrencyCount += 1; continue; }
    if (summary.profitMinor == null || summary.grossMinor == null || summary.splitsTotalMinor == null) { total.incompleteCount += 1; continue; }
    total.grossMinor += summary.grossMinor;
    total.expenseMinor += summary.expenseTotalMinor;
    total.splitsMinor += summary.splitsTotalMinor;
    total.profitMinor += summary.profitMinor;
  }
  return total;
}
