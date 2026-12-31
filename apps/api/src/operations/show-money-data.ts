import {
  DEAL_DEPOSIT_TASK,
  DEAL_FLOW_TASK_PREFIX,
  MONEY_OVERDUE_WINDOW_DAYS,
  dealTaskKey,
  moneyDay,
  settlementHasFigures,
  showMoneySummary,
  type MoneyOverdueRow,
  type ShowMoneyInput
} from "@storyboard/shared";
import { acceptedDealTotals } from "./accepted-deal-totals";
import type { Prisma } from "../generated/prisma/client";
import { BandEventStatus, BandEventType, DealStatus, SettlementStatus, TaskStatus } from "../generated/prisma/enums";

import { summarizeMerchSales } from "./merch.service";

/**
 * Reads behind the per-show money view. Every relation is filtered by the band
 * as well as the show, and nothing here writes or talks to another service.
 */
export function showMoneySelect(artistId: string) {
  return {
    id: true, artistId: true, type: true, status: true, title: true, startsAt: true, timezone: true, currency: true, updatedAt: true,
    guaranteeMinor: true, depositMinor: true, depositDueAt: true, balanceDueAt: true,
    dealType: true, doorSplitBasisPoints: true, expectedDoorGrossMinor: true, bonusMinor: true,
    agentCommissionBasisPoints: true, merchHouseCutBasisPoints: true,
    depositReceivedMinor: true, depositReceivedAt: true, balanceReceivedMinor: true, balanceReceivedAt: true,
    settlement: {
      select: {
        id: true, artistId: true, status: true, currency: true, grossMinor: true, merchAppliedMinor: true, depositReceivedMinor: true,
        splits: { select: { bandMemberId: true, basisPoints: true, amountMinor: true } }
      }
    },
    deals: {
      where: { artistId, status: DealStatus.accepted },
      orderBy: [{ acceptedAt: "desc" }, { id: "asc" }],
      select: {
        id: true, currency: true, offerAmountMinor: true, depositMinor: true, depositDueAt: true, balanceDueAt: true,
        buyerName: true, buyerEmail: true
      }
    },
    tasks: {
      where: { artistId, status: TaskStatus.done, sourceKey: { startsWith: DEAL_FLOW_TASK_PREFIX, endsWith: `:${DEAL_DEPOSIT_TASK[0]}` } },
      select: { sourceKey: true }
    },
    expenses: {
      where: { artistId },
      select: { id: true, category: true, description: true, amountMinor: true, currency: true },
      orderBy: [{ incurredAt: "asc" }, { id: "asc" }]
    },
    merchSales: {
      where: { artistId, item: { artistId } },
      select: { itemId: true, quantity: true, unitPriceMinor: true, item: { select: { name: true, variant: true, currency: true } } }
    }
  } satisfies Prisma.BandEventSelect;
}

export type ShowMoneyRow = Prisma.BandEventGetPayload<{ select: ReturnType<typeof showMoneySelect> }>;

/** The show's money terms: the show record first, accepted deals in its currency where the show is blank. */
export function showMoneyInput(row: ShowMoneyRow): ShowMoneyInput & { currencyReviewMessage: string | null; depositTaskKeys: string[] } {
  const settlement = row.settlement && row.settlement.artistId === row.artistId && row.settlement.status !== SettlementStatus.voided
    ? row.settlement : null;
  // A blank draft does not get to change the show's currency either.
  const settlementSetsCurrency = settlement && (settlementHasFigures(settlement) || settlement.depositReceivedMinor);
  const currency = ((settlementSetsCurrency ? settlement.currency : row.currency ?? settlement?.currency) ?? "USD").toUpperCase();
  const { matching: deals, feeMinor, depositMinor, currencyReviewMessage } = acceptedDealTotals(row.deals, currency);
  // Match the sheet's flat-fee projection when accepted fees are the only terms on a multi-deal show.
  const feesOnly = row.deals.length > 1 && feeMinor != null && row.guaranteeMinor == null &&
    row.doorSplitBasisPoints == null && row.expectedDoorGrossMinor == null;
  const dueMinor = row.depositMinor ?? depositMinor;
  const finished = new Set(row.tasks.map((task) => task.sourceKey));
  const deposits = deals.filter((deal) => deal.depositMinor || deal.depositDueAt);
  const contributing = deposits.length ? deposits : deals;
  const parts = contributing.map((deal) => ({
    minor: deal.depositMinor,
    dueAt: row.depositDueAt ?? deal.depositDueAt,
    checkedOff: finished.has(dealTaskKey(deal.id, DEAL_DEPOSIT_TASK[0]))
  }));
  const dates = new Set(parts.map((part) => moneyDay(part.dueAt)));
  const separateDates = dates.size > 1 && dueMinor != null;
  const firstOpen = parts.flatMap((part) => !part.checkedOff && part.dueAt ? [part.dueAt] : []).sort((a, b) => +a - +b)[0];
  const sales = row.merchSales.filter((sale) => sale.item.currency.toUpperCase() === currency);
  return {
    currency,
    currencyReviewMessage,
    depositTaskKeys: contributing.map((deal) => dealTaskKey(deal.id, DEAL_DEPOSIT_TASK[0])),
    settled: settlement,
    plan: {
      dealType: row.dealType ?? (feesOnly ? "guarantee" : null),
      guaranteeMinor: row.guaranteeMinor ?? feeMinor,
      bonusMinor: row.bonusMinor,
      doorGrossMinor: row.expectedDoorGrossMinor,
      doorSplitBasisPoints: row.doorSplitBasisPoints
    },
    merchGrossMinor: summarizeMerchSales(sales).grossMinor,
    expenses: row.expenses,
    agentCommissionBasisPoints: row.agentCommissionBasisPoints,
    merchHouseCutBasisPoints: row.merchHouseCutBasisPoints,
    deposit: {
      dueMinor,
      dueAt: separateDates ? null : row.depositDueAt ?? firstOpen ?? parts[0]?.dueAt ?? null,
      ...(parts.length > 1 ? { parts } : {}),
      receivedMinor: row.depositReceivedMinor,
      receivedAt: row.depositReceivedAt,
      checkedOff: parts.length > 0 && parts.every((part) => part.checkedOff)
    },
    balance: {
      dueAt: row.balanceDueAt ?? deals[0]?.balanceDueAt ?? null,
      receivedMinor: row.balanceReceivedMinor,
      receivedAt: row.balanceReceivedAt
    },
    showDate: row.startsAt
  };
}

export const BOOKED_SHOW_STATUSES = [BandEventStatus.confirmed, BandEventStatus.completed];

/** Booked shows that could owe money now. The calculation decides what is actually overdue. */
export async function moneyOverdueRows(
  db: Pick<Prisma.TransactionClient, "bandEvent">,
  artistId: string,
  now: Date,
  settlePromptEventIds: ReadonlySet<string> = new Set()
): Promise<MoneyOverdueRow[]> {
  const startOfDay = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const recent = { gte: new Date(+startOfDay - MONEY_OVERDUE_WINDOW_DAYS * 86_400_000), lt: startOfDay };
  const rows = await db.bandEvent.findMany({
    where: {
      artistId,
      type: BandEventType.gig,
      status: { in: BOOKED_SHOW_STATUSES },
      OR: [
        { depositDueAt: recent },
        { balanceDueAt: recent },
        { startsAt: recent },
        { deals: { some: { artistId, status: DealStatus.accepted, OR: [{ depositDueAt: recent }, { balanceDueAt: recent }] } } }
      ]
    },
    select: showMoneySelect(artistId),
    orderBy: [{ startsAt: "desc" }, { id: "asc" }],
    take: 200
  });
  return rows.map((row) => ({
    artistId: row.artistId,
    eventId: row.id,
    title: row.title,
    type: row.type,
    status: row.status,
    settlePromptOpen: settlePromptEventIds.has(row.id),
    summary: showMoneySummary(showMoneyInput(row), now)
  }));
}
