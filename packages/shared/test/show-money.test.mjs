import test from "node:test";
import assert from "node:assert/strict";
import {
  MONEY_MINOR_MAX,
  basisPointsOfMinor,
  buildShowInvoiceDraft,
  memberSharesSchema,
  profitRollup,
  showExpenseBucket,
  showMemberPayouts,
  showMoneyPatchSchema,
  showMoneySummary
} from "../dist/index.js";

const NOW = new Date("2026-12-14T15:00:00.000Z");
const date = (day) => new Date(`${day}T12:00:00.000Z`);

const input = (plan = {}, patch = {}) => ({
  currency: "USD",
  settled: null,
  plan: { dealType: "guarantee", guaranteeMinor: 50000, bonusMinor: null, doorGrossMinor: null, doorSplitBasisPoints: null, ...plan },
  merchGrossMinor: null,
  expenses: [],
  agentCommissionBasisPoints: null,
  merchHouseCutBasisPoints: null,
  deposit: { dueMinor: null, dueAt: null, receivedMinor: null, receivedAt: null },
  balance: { dueAt: null, receivedMinor: null, receivedAt: null },
  showDate: date("2026-12-20"),
  ...patch
});

function assertNoNaN(value, path = "summary") {
  if (typeof value === "number") assert.ok(Number.isSafeInteger(value), `${path} is ${value}`);
  else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) assertNoNaN(child, `${path}.${key}`);
}

test("basis points round half up to the cent and stay exact at the top of the range", () => {
  assert.equal(basisPointsOfMinor(5, 1000), 1);
  assert.equal(basisPointsOfMinor(4, 1000), 0);
  assert.equal(basisPointsOfMinor(1, 5000), 1);
  assert.equal(basisPointsOfMinor(1, 4999), 0);
  assert.equal(basisPointsOfMinor(12345, 0), 0);
  assert.equal(basisPointsOfMinor(12345, 10000), 12345);
  assert.equal(basisPointsOfMinor(MONEY_MINOR_MAX, 10000), MONEY_MINOR_MAX);
});

test("each deal type pays what the settlement sheet would, to the cent", () => {
  const gross = (plan) => showMoneySummary(input(plan), NOW).dealGrossMinor;
  const door = { doorGrossMinor: 123457, doorSplitBasisPoints: 7000 };
  assert.equal(gross({}), 50000);
  assert.equal(gross({ dealType: "door_split", guaranteeMinor: null, ...door }), 86419);
  assert.equal(gross({ dealType: "guarantee_vs_door", ...door }), 86419);
  assert.equal(showMoneySummary(input({ dealType: "guarantee_vs_door", ...door }), NOW).versusPaid, "door");
  assert.equal(gross({ dealType: "guarantee_vs_door", doorGrossMinor: 10000, doorSplitBasisPoints: 7000 }), 50000);
  const tie = showMoneySummary(input({ dealType: "guarantee_vs_door", doorGrossMinor: 50000, doorSplitBasisPoints: 10000 }), NOW);
  assert.equal(tie.versusPaid, "guarantee");
  assert.equal(gross({ dealType: "guarantee_plus_door", ...door }), 136419);
  assert.equal(gross({ bonusMinor: 2500 }), 52500);
});

test("missing terms give nulls and say why, never zero profit or NaN", () => {
  const cases = [
    [{ dealType: null }, ["deal_type"]],
    [{ guaranteeMinor: null }, ["guarantee"]],
    [{ dealType: "door_split" }, ["door_split", "expected_door"]],
    [{ dealType: "guarantee_vs_door", doorSplitBasisPoints: 7000 }, ["expected_door"]],
    [{ guaranteeMinor: MONEY_MINOR_MAX, bonusMinor: 1 }, ["total_too_large"]]
  ];
  for (const [plan, missing] of cases) {
    const summary = showMoneySummary(input(plan), NOW);
    assert.equal(summary.basis, "incomplete");
    assert.deepEqual(summary.missing, missing);
    assert.equal(summary.grossMinor, null);
    assert.equal(summary.profitMinor, null);
    assert.equal(summary.balance.dueMinor, null);
    assert.equal(summary.balance.status, "none");
    assertNoNaN(summary);
  }
});

test("profit takes off expenses, commission on the deal and the house cut on merch", () => {
  const summary = showMoneySummary(input({}, {
    merchGrossMinor: 10000,
    agentCommissionBasisPoints: 1500,
    merchHouseCutBasisPoints: 2000,
    expenses: [
      { category: "Fuel", amountMinor: 4000, currency: "usd" },
      { category: "travel", amountMinor: 1000, currency: "USD" },
      { category: "Per diem", amountMinor: 3000, currency: "USD" },
      { category: "strings", amountMinor: 1200, currency: "USD" },
      { category: "merch_cost", amountMinor: 2000, currency: "USD" },
      { category: "surprise", amountMinor: 1, currency: "USD" },
      { category: "gas", amountMinor: 99999, currency: "CAD" }
    ]
  }), NOW);
  assert.equal(summary.basis, "projected");
  assert.equal(summary.grossMinor, 60000);
  assert.deepEqual(summary.expensesByCategory, { gas: 5000, food: 3000, gear: 1200, merch_cost: 2000, other: 1 });
  assert.equal(summary.expenseTotalMinor, 11201);
  assert.equal(summary.otherCurrencyExpenseCount, 1);
  assert.equal(summary.agentCommissionMinor, 7500);
  assert.equal(summary.merchHouseCutMinor, 2000);
  assert.equal(summary.profitMinor, 60000 - 11201 - 9500);
  assert.equal(showExpenseBucket("Merch shirts"), "merch_cost");
  assertNoNaN(summary);
});

test("profit can be zero or negative", () => {
  const spend = (amountMinor) => showMoneySummary(input({}, { expenses: [{ category: "gas", amountMinor, currency: "USD" }] }), NOW).profitMinor;
  assert.equal(spend(50000), 0);
  assert.equal(spend(50001), -1);
});

test("a saved settlement wins over the plan, and a voided one is ignored", () => {
  const settled = { status: "draft", grossMinor: 90000, merchAppliedMinor: 10000, depositReceivedMinor: 20000 };
  const summary = showMoneySummary(input({ dealType: null }, { settled, agentCommissionBasisPoints: 1000 }), NOW);
  assert.equal(summary.basis, "settled");
  assert.equal(summary.grossMinor, 90000);
  assert.equal(summary.dealGrossMinor, 80000);
  assert.equal(summary.agentCommissionMinor, 8000);
  assert.equal(summary.deposit.receivedMinor, 20000);
  assert.equal(summary.balance.dueMinor, 60000);
  assert.equal(showMoneySummary(input({}, { settled: { ...settled, status: "voided" } }), NOW).basis, "projected");
});

test("deposit status follows the calendar day", () => {
  const status = (dueAt, receivedMinor = null, dueMinor = 25000, now = NOW) => showMoneySummary(input({}, {
    deposit: { dueMinor, dueAt: dueAt ? new Date(dueAt) : null, receivedMinor, receivedAt: receivedMinor ? NOW : null }
  }), now).deposit;
  assert.equal(status(null, null, null).status, "none");
  assert.equal(status("2026-12-20T12:00:00Z").status, "due");
  assert.equal(status("2026-12-14T00:00:00Z").status, "due");
  assert.equal(status("2026-12-14T23:30:00Z", null, 25000, new Date("2026-12-14T23:59:00Z")).status, "due");
  assert.equal(status("2026-12-13T23:30:00Z").status, "overdue");
  assert.equal(status("2026-12-20T12:00:00Z", 10000).status, "partial");
  assert.deepEqual([status("2026-12-10T12:00:00Z", 10000).status, status("2026-12-10T12:00:00Z", 10000).outstandingMinor], ["overdue", 15000]);
  assert.equal(status("2026-12-10T12:00:00Z", 25000).status, "paid");
  assert.equal(status("2026-12-10T12:00:00Z", null, null).status, "overdue");
  assert.equal(status("2026-12-10T12:00:00Z", null, null).outstandingMinor, null);
});

test("balance is the deal pay less receipts, and finalized means squared up", () => {
  const past = { showDate: date("2026-12-01"), merchGrossMinor: 9000, deposit: { dueMinor: 20000, dueAt: null, receivedMinor: 20000, receivedAt: NOW } };
  const open = showMoneySummary(input({}, past), NOW);
  assert.deepEqual([open.balance.dueMinor, open.balance.dueOn, open.balance.status], [30000, "2026-12-01", "overdue"]);
  const paid = showMoneySummary(input({}, { ...past, balance: { dueAt: null, receivedMinor: 30000, receivedAt: NOW } }), NOW);
  assert.equal(paid.balance.status, "paid");
  const part = showMoneySummary(input({}, { ...past, balance: { dueAt: null, receivedMinor: 100, receivedAt: NOW } }), NOW);
  assert.deepEqual([part.balance.status, part.balance.dueMinor], ["overdue", 29900]);
  const over = showMoneySummary(input({}, { ...past, balance: { dueAt: null, receivedMinor: 40000, receivedAt: NOW } }), NOW);
  assert.deepEqual([over.balance.status, over.balance.overpaidMinor], ["paid", 10000]);
  const later = showMoneySummary(input({}, { ...past, balance: { dueAt: date("2026-12-30"), receivedMinor: null, receivedAt: null } }), NOW);
  assert.equal(later.balance.status, "due");
  const finalized = showMoneySummary(input({}, { ...past, settled: { status: "finalized", grossMinor: 50000, merchAppliedMinor: 0, depositReceivedMinor: null } }), NOW);
  assert.deepEqual([finalized.finalized, finalized.balance.status, finalized.balance.dueMinor], [true, "settled", 0]);
});

test("a finalized balance reads as received only when a receipt says so", () => {
  const settled = { status: "finalized", grossMinor: 50000, merchAppliedMinor: 0, depositReceivedMinor: null };
  const status = (deposit, balance) => showMoneySummary(input({}, {
    settled,
    deposit: { dueMinor: null, dueAt: null, receivedMinor: deposit, receivedAt: deposit ? NOW : null },
    balance: { dueAt: null, receivedMinor: balance, receivedAt: balance ? NOW : null }
  }), NOW).balance.status;
  assert.equal(status(null, null), "settled");
  assert.equal(status(null, 100), "paid");
  assert.equal(status(null, 50000), "paid");
  assert.equal(status(50000, null), "paid");
});

test("a checked-off deposit task is never overdue and counts as collected without a receipt", () => {
  const summary = (deposit) => showMoneySummary(input({}, {
    showDate: date("2026-12-01"),
    deposit: { dueMinor: 25000, dueAt: date("2026-12-10"), receivedMinor: null, receivedAt: null, ...deposit }
  }), NOW);
  const open = summary({ checkedOff: false });
  assert.deepEqual([open.deposit.status, open.balance.dueMinor, open.balance.status], ["overdue", 50000, "overdue"]);
  const done = summary({ checkedOff: true });
  assert.deepEqual(
    [done.deposit.status, done.deposit.receivedMinor, done.deposit.checkedOffMinor, done.deposit.outstandingMinor, done.balance.dueMinor, done.balance.status],
    ["settled", 0, 25000, 0, 25000, "overdue"]
  );
  // A short receipt stays visible as short, and still counts only what arrived.
  const short = summary({ checkedOff: true, receivedMinor: 10000, receivedAt: NOW });
  assert.deepEqual([short.deposit.status, short.deposit.outstandingMinor, short.deposit.checkedOffMinor, short.balance.dueMinor], ["partial", 15000, 0, 40000]);
  assert.equal(summary({ checkedOff: true, dueMinor: null }).deposit.status, "settled");
  const invoice = buildShowInvoiceDraft({
    kind: "invoice", eventId: "show-a", bandName: "Example Band", show: { title: "Example Hall", startsAt: date("2026-12-01") },
    venue: null, contact: null, buyer: null, terms: input().plan, summary: done
  }, NOW);
  assert.deepEqual(invoice.lineItems.map((line) => line.amountMinor), [50000, -25000]);
  assert.equal(invoice.balanceMinor, 25000);
  assert.doesNotMatch(invoice.email.body, /Deposit: /);
});

test("a blank unfinalized settlement leaves the booked plan in charge", () => {
  const blank = { status: "draft", grossMinor: 0, merchAppliedMinor: 0, depositReceivedMinor: null };
  for (const status of ["draft", "ready"]) {
    const summary = showMoneySummary(input({}, { settled: { ...blank, status } }), NOW);
    assert.deepEqual([summary.basis, summary.dealGrossMinor, summary.balance.dueMinor, summary.balance.status], ["projected", 50000, 50000, "due"]);
    const invoice = buildShowInvoiceDraft({
      kind: "invoice", eventId: "show-a", bandName: "Example Band", show: { title: "Example Hall", startsAt: date("2026-12-20") },
      venue: null, contact: null, buyer: null, terms: input().plan, summary
    }, NOW);
    assert.equal(invoice.totalMinor, 50000);
    assert.doesNotMatch(invoice.email.body, /per settlement|\$0\.00/);
  }
  // Real figures, or a finalized night that paid nothing, still win.
  assert.equal(showMoneySummary(input({}, { settled: { ...blank, grossMinor: 100 } }), NOW).dealGrossMinor, 100);
  assert.equal(showMoneySummary(input({}, { settled: { ...blank, status: "finalized" } }), NOW).dealGrossMinor, 0);
});

test("a receipt against no agreed deposit amount is recorded, not received", () => {
  const status = (patch) => showMoneySummary(input({}, {
    deposit: { dueMinor: null, dueAt: null, receivedMinor: 1, receivedAt: NOW, ...patch }
  }), NOW).deposit.status;
  assert.equal(status({}), "recorded");
  assert.equal(status({ dueAt: date("2026-12-10") }), "recorded");
  assert.equal(status({ dueAt: date("2026-12-10"), checkedOff: true }), "paid");
});

const members = (...shares) => shares.map((share, index) => ({ id: `m${index}`, name: `Player ${index}`, active: true, defaultSplitBasisPoints: share }));

test("member payouts always add up to the profit", () => {
  const equal = showMemberPayouts({ profitMinor: 10000, members: members(null, null, null) });
  assert.equal(equal.source, "equal");
  assert.equal(equal.payouts.reduce((sum, row) => sum + row.amountMinor, 0), 10000);
  assert.deepEqual(equal.payouts.map((row) => row.basisPoints), [3333, 3333, 3334]);
  const shares = showMemberPayouts({ profitMinor: 10001, members: members(5000, 3000, 2000) });
  assert.equal(shares.source, "member_defaults");
  assert.deepEqual(shares.payouts.map((row) => row.amountMinor), [5001, 3000, 2000]);
  const short = showMemberPayouts({ profitMinor: 100, members: members(5000, 3000) });
  assert.equal(short.source, "equal");
  assert.match(short.reason, /do not total 100%/);
  assert.equal(equal.reason, null);
  const shareList = (...basisPoints) => ({ shares: basisPoints.map((value, index) => ({ bandMemberId: `m${index}`, basisPoints: value })) });
  assert.equal(memberSharesSchema.safeParse(shareList(3333, 3333, 3334)).success, true);
  assert.equal(memberSharesSchema.safeParse(shareList(5000, 4999)).success, false);
  assert.equal(memberSharesSchema.safeParse(shareList(5000, 5001)).success, false);
  assert.equal(memberSharesSchema.safeParse({ shares: [{ bandMemberId: "a", basisPoints: 5000 }, { bandMemberId: "a", basisPoints: 5000 }] }).success, false);
  const inactive = members(null, null);
  inactive[1].active = false;
  assert.deepEqual(showMemberPayouts({ profitMinor: 101, members: inactive }).payouts.map((row) => row.amountMinor), [101]);
  const settled = showMemberPayouts({ profitMinor: 1000, members: members(5000, 5000), settlementSplits: [{ bandMemberId: "m1", basisPoints: 10000 }] });
  assert.deepEqual([settled.source, settled.payouts[0].name, settled.payouts[0].amountMinor], ["settlement", "Player 1", 1000]);
});

test("a loss pays nobody and reports the shortfall; unknown profit stays null", () => {
  const loss = showMemberPayouts({ profitMinor: -500, members: members(null, null) });
  assert.deepEqual([loss.shortfallMinor, loss.payouts.map((row) => row.amountMinor)], [500, [0, 0]]);
  assert.deepEqual(showMemberPayouts({ profitMinor: null, members: members(null) }).payouts.map((row) => row.amountMinor), [null]);
  assert.equal(showMemberPayouts({ profitMinor: 1, members: [] }).source, null);
});

test("the money patch is strict and keeps a receipt's amount and date together", () => {
  const stamp = "2026-12-14T00:00:00.000Z";
  const ok = (fields) => showMoneyPatchSchema.safeParse({ expectedUpdatedAt: stamp, ...fields }).success;
  assert.equal(ok({ dealType: "guarantee" }), true);
  assert.equal(ok({}), false);
  assert.equal(ok({ sendInvoice: true }), false);
  assert.equal(ok({ agentCommissionBasisPoints: 10001 }), false);
  assert.equal(ok({ guaranteeMinor: -1 }), false);
  assert.equal(ok({ guaranteeMinor: 1.5 }), false);
  assert.equal(ok({ depositReceivedMinor: 100, depositReceivedAt: stamp }), true);
  assert.equal(ok({ depositReceivedMinor: null, depositReceivedAt: null }), true);
  assert.equal(ok({ depositReceivedAt: stamp }), false);
  assert.equal(ok({ balanceReceivedMinor: 100 }), false);
  assert.equal(ok({ balanceReceivedMinor: 0, balanceReceivedAt: stamp }), false);
});

test("the month rollup counts incomplete and other-currency shows instead of adding zero", () => {
  const row = (eventId, showDate, plan, patch) => ({ eventId, title: eventId, showDate, summary: showMoneySummary(input(plan, patch), NOW) });
  const rollup = profitRollup([
    row("last-day", "2026-12-31T23:59:59.000Z"),
    row("first-day", "2026-12-01T00:00:00.000Z"),
    row("incomplete", "2026-12-05T00:00:00.000Z", { dealType: null }),
    row("cad", "2026-12-06T00:00:00.000Z", {}, { currency: "CAD" }),
    row("november", "2026-11-30T23:59:59.000Z"),
    row("january", "2027-01-01T00:00:00.000Z"),
    row("undated", null)
  ], "2026-12", "USD");
  assert.deepEqual(rollup.shows.map((show) => show.eventId), ["first-day", "incomplete", "cad", "last-day"]);
  assert.deepEqual([rollup.profitMinor, rollup.grossMinor, rollup.incompleteCount, rollup.otherCurrencyCount], [100000, 100000, 1, 1]);
  const toDate = profitRollup([
    row("played", "2026-12-14T23:00:00.000Z"),
    row("next-week", "2026-12-20T20:00:00.000Z")
  ], "2026-12", "USD", "2026-12-14");
  assert.deepEqual([toDate.profitMinor, toDate.upcomingCount, toDate.shows.map((show) => show.upcoming)], [50000, 1, [false, true]]);
});
