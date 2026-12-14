import {
  buildShowInvoiceDraft,
  moneyOverdueCandidates,
  rankManagerToday,
  rankManagerTodayWorkspaces,
  showMoneySummary,
  type MoneyOverdueRow,
  type ShowMoneyInput
} from "@storyboard/shared";

/** Golden checks for overdue show money. Fictional data; fixed clock. */
const NOW = new Date("2026-12-14T15:00:00.000Z");
const at = (day: string) => new Date(`${day}T12:00:00.000Z`);

function money(patch: Partial<ShowMoneyInput> = {}): ShowMoneyInput {
  return {
    currency: "USD",
    settled: null,
    plan: { dealType: "guarantee", guaranteeMinor: 50000, bonusMinor: null, doorGrossMinor: null, doorSplitBasisPoints: null },
    merchGrossMinor: null,
    expenses: [],
    agentCommissionBasisPoints: null,
    merchHouseCutBasisPoints: null,
    deposit: { dueMinor: 25000, dueAt: at("2026-12-10"), receivedMinor: null, receivedAt: null },
    balance: { dueAt: null, receivedMinor: null, receivedAt: null },
    showDate: at("2026-12-20"),
    ...patch
  };
}

const row = (patch: Partial<ShowMoneyInput> = {}, over: Partial<MoneyOverdueRow> = {}): MoneyOverdueRow => ({
  artistId: "band-a",
  eventId: "show-a",
  title: "Lantern Room",
  type: "gig",
  status: "confirmed",
  settlePromptOpen: false,
  summary: showMoneySummary(money(patch), NOW),
  ...over
});

const keys = (rows: MoneyOverdueRow[], artistId = "band-a") =>
  rankManagerToday(moneyOverdueCandidates(artistId, rows, NOW)).items.map((item) => item.key);

const deposit = (dueOn: string, receivedMinor: number | null = null): Partial<ShowMoneyInput> => ({
  deposit: { dueMinor: 25000, dueAt: at(dueOn), receivedMinor, receivedAt: receivedMinor ? NOW : null }
});

const pastShow: Partial<ShowMoneyInput> = {
  showDate: at("2026-12-01"),
  deposit: { dueMinor: null, dueAt: null, receivedMinor: null, receivedAt: null }
};

export function evaluateMoneyOverdue() {
  const only = (result: string[], key?: string) => JSON.stringify(result) === JSON.stringify(key ? [key] : []);
  const depositKey = "money_overdue:deposit:show-a";
  const balanceKey = "money_overdue:balance:show-a";

  const otherBand = row({}, { artistId: "band-b", eventId: "show-b", title: "Other Band Secret Room" });
  const scoped = moneyOverdueCandidates("band-a", [row(), otherBand], NOW);
  const merged = rankManagerTodayWorkspaces([{ artistId: "band-a", ...rankManagerToday(scoped) }]);
  const partial = moneyOverdueCandidates("band-a", [row(deposit("2026-12-10", 10000))], NOW);

  const draft = buildShowInvoiceDraft({
    kind: "invoice", eventId: "show-a", bandName: "The Paper Kites Club",
    show: { title: "Lantern Room", startsAt: at("2026-12-20") },
    venue: { name: "Lantern Room" }, contact: null, buyer: null,
    terms: money().plan, summary: showMoneySummary(money(), NOW)
  }, NOW);

  const cases: [string, boolean][] = [
    ["money-deposit-overdue-surfaces", only(keys([row()]), depositKey)],
    ["money-deposit-paid-silent", only(keys([row(deposit("2026-12-10", 25000))]))],
    ["money-deposit-partial-surfaces", partial.length === 1 && partial[0]!.detail.startsWith("$150.00")],
    ["money-deposit-future-silent", only(keys([row(deposit("2026-12-20"))]))],
    ["money-deposit-due-today-silent", only(keys([row(deposit("2026-12-14"))]))],
    ["money-other-band-never-leaks", scoped.length === 1 && !/show-b|Other Band/.test(JSON.stringify([scoped, merged]))],
    ["money-balance-overdue-surfaces", only(keys([row(pastShow)]), balanceKey)],
    ["money-balance-finalized-silent", only(keys([row({ ...pastShow, settled: { status: "finalized", grossMinor: 50000, merchAppliedMinor: 0, depositReceivedMinor: null } })]))],
    ["money-balance-defers-to-settle-prompt", only(keys([row(pastShow, { settlePromptOpen: true })]))],
    ["money-invoice-draft-no-send", draft.draft && /does not send/.test(draft.notice)
      && !/https?:|mailto:/i.test(draft.email.body)
      && !Object.keys(draft).some((key) => /^send|payment/i.test(key))]
  ];
  return cases.map(([name, passed]) => ({
    name,
    source: "golden" as const,
    passed,
    detail: passed ? "Show money reminders stayed accurate, scoped and draft-only." : "Show money reminder or draft behaved unexpectedly."
  }));
}
