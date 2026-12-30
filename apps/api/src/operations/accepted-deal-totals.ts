type DealAmounts = { currency?: string; offerAmountMinor?: number | null; depositMinor?: number | null };

/** Callers supply accepted deals only. A missing amount stays unknown, while an explicit zero counts. */
export function acceptedDealTotals<D extends DealAmounts>(accepted: D[], currency: string) {
  const matching: D[] = [];
  const otherCurrencies = new Set<string>();
  for (const deal of accepted) {
    const code = deal.currency?.trim().toUpperCase() || currency;
    if (code === currency) matching.push(deal);
    else otherCurrencies.add(code);
  }
  const total = (key: "offerAmountMinor" | "depositMinor") => {
    const amounts = matching.flatMap((deal) => deal[key] ?? []);
    return amounts.length ? amounts.reduce((sum, amount) => sum + amount, 0) : null;
  };
  const currencyReviewMessage = otherCurrencies.size
    ? `These ${currency} totals exclude deals in ${[...otherCurrencies].sort().join(", ")}.`
    : null;
  return { matching, feeMinor: total("offerAmountMinor"), depositMinor: total("depositMinor"), currencyReviewMessage };
}
