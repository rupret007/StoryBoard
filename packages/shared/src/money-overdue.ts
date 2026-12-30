import { formatMinorAmount } from "./advance-packet";
import type { ManagerTodayCandidate } from "./manager-today";
import { moneyDay, type ShowMoneySummary } from "./show-money";

/** Shows older than this stop raising money reminders. */
export const MONEY_OVERDUE_WINDOW_DAYS = 120;

export type MoneyOverdueRow = {
  artistId: string;
  eventId: string;
  title: string;
  type: string;
  status: string;
  summary: ShowMoneySummary;
  /** True when Today already asks to settle this show. */
  settlePromptOpen: boolean;
};

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * Overdue deposits and balances for one band's Today list. Rows from any other
 * band are dropped here as well as in the query. Items link to the show; they
 * prepare and send nothing.
 */
export function moneyOverdueCandidates(artistId: string, rows: readonly MoneyOverdueRow[], now: Date): ManagerTodayCandidate[] {
  const today = moneyDay(now)!;
  const candidates: ManagerTodayCandidate[] = [];
  for (const row of rows) {
    if (row.artistId !== artistId || row.type !== "gig" || row.status === "cancelled") continue;
    const { summary } = row;
    const href = `/operations/events/${row.eventId}#money`;
    const item = (part: "deposit" | "balance", label: string, amountMinor: number | null, dueOn: string): ManagerTodayCandidate => ({
      kind: "money_overdue",
      key: `money_overdue:${part}:${row.eventId}`,
      title: `${label} overdue: ${row.title}`,
      detail: `${amountMinor == null ? `The ${part}` : formatMinorAmount(amountMinor, summary.currency)} was due ${dueOn}. Check whether it arrived; BandDuder sends nothing.`,
      href,
      dueOn,
      urgency: daysBetween(dueOn, today)
    });
    // A finalized settlement means the night is squared up.
    if (summary.finalized) continue;
    const { deposit, balance } = summary;
    if (deposit.status === "overdue" && deposit.dueOn) {
      const reminder = item("deposit", "Deposit", deposit.overdueMinor, deposit.dueOn);
      if (deposit.separateDates && deposit.overdueMinor != null) {
        reminder.detail = `${formatMinorAmount(deposit.overdueMinor, summary.currency)} overdue. Earliest due date ${deposit.dueOn}. Check whether it arrived.`;
      }
      candidates.push(reminder);
    }
    if (balance.status === "overdue" && balance.dueOn && !row.settlePromptOpen) {
      candidates.push(item("balance", "Balance", balance.dueMinor, balance.dueOn));
    }
  }
  return candidates;
}
