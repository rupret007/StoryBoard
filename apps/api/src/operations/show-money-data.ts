import {
  DEAL_DEPOSIT_TASK,
  DEAL_FLOW_TASK_PREFIX,
  MONEY_OVERDUE_WINDOW_DAYS,
  showMoneySummary,
  type MoneyOverdueRow,
  type ShowMoneyInput
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { BandEventStatus, BandEventType, DealStatus, TaskStatus } from "../generated/prisma/enums";

import { dealNames, depositCheckedOff, openAfterCheckOff, recordedCurrency, settleUpBasis } from "./deal-money";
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
        id: true, title: true, currency: true, offerAmountMinor: true, depositMinor: true, depositDueAt: true, balanceDueAt: true,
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

/** The show's money terms: the show record first, the accepted deal where the show is blank. */
export function showMoneyInput(row: ShowMoneyRow): ShowMoneyInput {
  const { settlement, currency } = settleUpBasis(row);
  const accepted = row.deals[0];
  const deal = accepted && accepted.currency.toUpperCase() === currency ? accepted : null;
  // The query returns finished deposit tasks only.
  const tasks = row.tasks.map((task) => ({ ...task, status: TaskStatus.done }));
  const depositDue = row.depositMinor ?? deal?.depositMinor ?? null;
  // A deposit saved on the show stands for every accepted deal, so one deal's task does not settle the others' part.
  const open = row.depositMinor == null ? null : openAfterCheckOff(row.deals, tasks, (value) => (recordedCurrency(value) ?? currency) === currency);
  const checkedOff = row.depositMinor == null ? accepted != null && depositCheckedOff(accepted, tasks) : open === 0;
  const sales = row.merchSales.filter((sale) => sale.item.currency.toUpperCase() === currency);
  return {
    currency,
    settled: settlement,
    plan: {
      dealType: row.dealType,
      guaranteeMinor: row.guaranteeMinor ?? deal?.offerAmountMinor ?? null,
      bonusMinor: row.bonusMinor,
      doorGrossMinor: row.expectedDoorGrossMinor,
      doorSplitBasisPoints: row.doorSplitBasisPoints
    },
    merchGrossMinor: summarizeMerchSales(sales).grossMinor,
    expenses: row.expenses,
    agentCommissionBasisPoints: row.agentCommissionBasisPoints,
    merchHouseCutBasisPoints: row.merchHouseCutBasisPoints,
    deposit: {
      dueMinor: depositDue,
      dueAt: row.depositDueAt ?? deal?.depositDueAt ?? null,
      receivedMinor: row.depositReceivedMinor,
      receivedAt: row.depositReceivedAt,
      checkedOff,
      checkedOffMinor: open == null || depositDue == null ? 0 : Math.max(0, depositDue - open)
    },
    balance: {
      dueAt: row.balanceDueAt ?? deal?.balanceDueAt ?? null,
      receivedMinor: row.balanceReceivedMinor,
      receivedAt: row.balanceReceivedAt
    },
    showDate: row.startsAt
  };
}

/** These terms can be edited, so they come from the newest accepted deal only. Say so when the show has others. */
export function severalDealsNote(row: ShowMoneyRow): string | null {
  const [used] = row.deals;
  if (!used || row.deals.length < 2) return null;
  const { plan, deposit, balance } = showMoneyInput(row);
  const filled = (row.guaranteeMinor == null && plan.guaranteeMinor != null) || (row.depositMinor == null && deposit.dueMinor != null)
    || (row.depositDueAt == null && deposit.dueAt != null) || (row.balanceDueAt == null && balance.dueAt != null);
  return `This show has ${row.deals.length} accepted deals. ${filled ? `Anything not saved here comes from ${dealNames([used])} only. Check` : "Check"} that the guarantee and deposit cover them all.`;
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
