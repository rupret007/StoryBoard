import { DEAL_DEPOSIT_TASK, dealTaskKey, settlementHasFigures } from "@storyboard/shared";

/**
 * What the accepted deals on one show ask for. Readiness and the day-of page both
 * read it, so the two boxes on that page cannot name different money.
 */
type MoneyInvoice = { id: string; paidMinor: number; status: string; currency?: string | null };
type MoneyDeal<I> = { id: string; title?: string | null; status: string; currency?: string | null; offerAmountMinor?: number | null; depositMinor?: number | null; invoices?: I[] };
type MoneySettlement = { artistId?: string; status: string; currency: string; grossMinor: number; merchAppliedMinor: number; depositReceivedMinor: number | null };
type SettleUpEvent<S extends MoneySettlement = MoneySettlement> = { artistId?: string; currency?: string | null; settlement?: S | null; depositReceivedMinor?: number | null; balanceReceivedMinor?: number | null };
/** What Settle up stores on a show. Every place that reads readiness passes these. */
export type SettleUpFields = Pick<SettleUpEvent, "artistId" | "settlement" | "depositReceivedMinor" | "balanceReceivedMinor">;
type DepositTask = { status: string; sourceKey?: string | null };
type MoneyEvent<I> = SettleUpEvent & { tasks?: DepositTask[]; guaranteeMinor?: number | null; depositMinor?: number | null; deals: MoneyDeal<I>[]; invoices: I[] };

export function recordedCurrency(value: string | undefined | null): string | null {
  return value?.trim().toUpperCase() || null;
}

/** The database returns a show's deals in no fixed order. Sorted, nothing printed depends on it. */
export function dealsInOrder<D extends { id: string }>(deals: D[]): D[] {
  return [...deals].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

export function isAcceptedDeal(deal: { status: string }) { return deal.status === "accepted" || deal.status === "completed"; }

/** Names two deals at most, so a long list still fits the one line a step gets on a phone. */
export function dealNames(deals: { title?: string | null }[]) {
  const names = deals.map((deal) => `“${deal.title?.trim() || "Untitled deal"}”`);
  return names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" and ");
}

/** Every invoice of the show once, whether it hangs on the show, on a deal or on both. */
export function showInvoices<I extends { id: string }>(event: { deals: { id: string; invoices?: I[] }[]; invoices: I[] }): I[] {
  return [...new Map([...event.invoices, ...dealsInOrder(event.deals).flatMap((deal) => deal.invoices ?? [])].map((invoice) => [invoice.id, invoice])).values()];
}

/** The settlement Settle up works from and the currency it shows. A blank draft does not get to change the show's currency. */
export function settleUpBasis<S extends MoneySettlement>(event: SettleUpEvent<S>): { settlement: S | null; currency: string } {
  const saved = event.settlement;
  const settlement = saved && saved.artistId === event.artistId && saved.status !== "voided" ? saved : null;
  const setsCurrency = settlement && (settlementHasFigures(settlement) || settlement.depositReceivedMinor);
  return { settlement, currency: ((setsCurrency ? settlement.currency : event.currency ?? settlement?.currency) ?? "USD").toUpperCase() };
}

function recordedReceipt(event: SettleUpEvent) {
  return event.depositReceivedMinor ?? settleUpBasis(event).settlement?.depositReceivedMinor ?? 0;
}

/** Money a person recorded under Settle up, in the one currency it was recorded in. It belongs to the show, not to one deal. */
export function settleUpReceipt(event: SettleUpEvent, currency: string) {
  const basis = settleUpBasis(event);
  if (recordedCurrency(basis.currency) !== recordedCurrency(currency)) return { depositMinor: 0, totalMinor: 0 };
  const depositMinor = recordedReceipt(event);
  return { depositMinor, totalMinor: depositMinor + (event.balanceReceivedMinor ?? 0) };
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** A person finished the deal's "check the deposit arrived" task. */
export function depositCheckedOff(deal: { id: string }, tasks: DepositTask[] = []) {
  const sourceKey = dealTaskKey(deal.id, DEAL_DEPOSIT_TASK[0]);
  return tasks.some((task) => task.status === "done" && task.sourceKey === sourceKey);
}

/**
 * What the accepted deals still ask for once the finished deposit tasks are counted, or null when none is finished.
 * A task answers for its own deal, and with every task finished also for a larger deposit saved on the show.
 */
export function openAfterCheckOff<D extends { id: string; currency?: string | null; depositMinor?: number | null }>(
  accepted: D[], tasks: DepositTask[] | undefined, matches: (currency: string | undefined | null) => boolean, paidOn: (deal: D) => number = () => 0
): number | null {
  if (!accepted.some((deal) => depositCheckedOff(deal, tasks))) return null;
  return sum(accepted.filter((deal) => !depositCheckedOff(deal, tasks) && matches(deal.currency)).map((deal) => Math.max(0, (deal.depositMinor ?? 0) - paidOn(deal))));
}

/** Deposit money in one currency. A blank currency means the show's own. */
export function showDeposit<I extends MoneyInvoice>(event: MoneyEvent<I>, currency: string) {
  const own = recordedCurrency(event.currency) ?? "USD";
  const matches = (value: string | undefined | null) => (recordedCurrency(value) ?? own) === currency;
  const paidOn = (invoices: I[]) => sum(invoices.filter((invoice) => invoice.status !== "voided" && matches(invoice.currency)).map((invoice) => invoice.paidMinor));
  const accepted = event.deals.filter((deal) => isAcceptedDeal(deal) && matches(deal.currency));
  const paidMinor = paidOn(showInvoices(event));
  const fromDealsMinor = sum(accepted.map((deal) => deal.depositMinor ?? 0));
  const expectedMinor = Math.max(currency === own ? event.depositMinor ?? 0 : 0, fromDealsMinor);
  // Money paid on a deal's invoice is that deal's, also when that deal was declined. Only money tied to no deal may cover any of them.
  const tied = accepted.map((deal) => ({ depositMinor: deal.depositMinor ?? 0, paidMinor: paidOn(deal.invoices ?? []) }));
  const onDeals = new Set(event.deals.flatMap((deal) => deal.invoices ?? []).map((invoice) => invoice.id));
  const looseMinor = paidOn(event.invoices.filter((invoice) => !onDeals.has(invoice.id)));
  const countedMinor = accepted.length ? looseMinor + sum(tied.map((deal) => deal.paidMinor)) : paidMinor;
  const shortMinor = sum(tied.map((deal) => Math.max(0, deal.depositMinor - deal.paidMinor))) - looseMinor;
  const openByInvoices = Math.max(0, shortMinor, expectedMinor - countedMinor);
  // Settle up holds the deposit money of the whole show, and the same payment may sit on an invoice too.
  // Nothing says which, so the two are never added: the record that got further counts.
  const receivedMinor = settleUpReceipt(event, currency).depositMinor;
  const openByRecords = Math.min(openByInvoices, Math.max(0, expectedMinor - receivedMinor));
  // An amount saved under Settle up says more than a finished task, so a short one still shows as short there and here.
  const openByTasks = recordedReceipt(event) ? null : openAfterCheckOff(event.deals.filter(isAcceptedDeal), event.tasks, matches, (deal) => paidOn(deal.invoices ?? []));
  const remainingMinor = Math.min(openByRecords, openByTasks ?? openByRecords);
  return { fromDealsMinor, expectedMinor, paidMinor, remainingMinor, byTaskOnly: remainingMinor < openByRecords, inBothPlaces: receivedMinor > 0 && countedMinor > 0 };
}

/** The deposit still open in each currency an accepted deal or the show itself uses, the show's own first. */
export function openDeposits<I extends MoneyInvoice>(event: MoneyEvent<I>) {
  const own = recordedCurrency(event.currency) ?? "USD";
  const others = event.deals.filter(isAcceptedDeal).map((deal) => recordedCurrency(deal.currency) ?? own).filter((currency) => currency !== own).sort();
  return [...new Set([own, ...others])]
    .map((currency) => ({ currency, remainingMinor: showDeposit(event, currency).remainingMinor }))
    .filter((deposit) => deposit.remainingMinor > 0);
}

/** The fee of all accepted deals together, and one plain line about what the amounts leave out. */
export function showFee<I extends MoneyInvoice>(event: MoneyEvent<I>) {
  const own = recordedCurrency(event.currency) ?? "USD";
  const accepted = dealsInOrder(event.deals).filter(isAcceptedDeal);
  const matching = accepted.filter((deal) => (recordedCurrency(deal.currency) ?? own) === own);
  const foreign = accepted.filter((deal) => !matching.includes(deal));
  const withFee = matching.filter((deal) => deal.offerAmountMinor != null);
  const withoutFee = matching.filter((deal) => deal.offerAmountMinor == null);
  const feeMinor = withFee.length ? sum(withFee.map((deal) => deal.offerAmountMinor ?? 0)) : event.guaranteeMinor ?? null;
  const deposit = showDeposit(event, own);
  const added = [
    ...(withFee.length > 1 ? ["fee"] : []),
    ...(matching.filter((deal) => deal.depositMinor).length > 1 && deposit.expectedMinor === deposit.fromDealsMinor ? ["deposit"] : [])
  ];
  const note: string[] = [];
  if (accepted.length > 1) {
    note.push(`This show has ${accepted.length} accepted deals.`);
    if (added.length) note.push(`The ${added.join(" and ")} shown ${added.length > 1 ? "add" : "adds"} them up.`);
    if (withoutFee.length) note.push(`${dealNames(withoutFee)} ${withoutFee.length === 1 ? "has" : "have"} no fee yet.`);
  }
  if (deposit.remainingMinor > deposit.expectedMinor - deposit.paidMinor && deposit.remainingMinor > 0) note.push("Money paid on one deal doesn’t count toward another deal’s deposit.");
  if (deposit.byTaskOnly) {
    const done = accepted.filter((deal) => depositCheckedOff(deal, event.tasks));
    note.push(`The deposit ${done.length === 1 ? "task" : "tasks"}${accepted.length > 1 ? ` for ${dealNames(done)}` : ""} ${done.length === 1 ? "is" : "are"} checked off, but no amount is recorded.`);
  }
  if (deposit.inBothPlaces && deposit.remainingMinor > 0) note.push("Deposit money under Settle up and on an invoice counts once, using the larger amount. If they were separate payments, record the total under Settle up.");
  if (foreign.length) note.push(`${dealNames(foreign)} ${foreign.length === 1 ? "is" : "are"} in ${[...new Set(foreign.map((deal) => recordedCurrency(deal.currency)))].sort().join(" and ")}, so ${foreign.length === 1 ? "it isn’t" : "they aren’t"} in these ${own} amounts.`);
  return { feeMinor, note: note.length ? note.join(" ") : null };
}
