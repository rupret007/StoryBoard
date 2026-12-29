import test from "node:test";
import assert from "node:assert/strict";
import { depositToRecord, showMoneySummary } from "@storyboard/shared";
import { deterministicShowReadiness } from "../dist/operations/event-readiness.js";
import { deterministicEventDayOf } from "../dist/operations/event-day-of.js";
import moneyData from "../dist/operations/show-money-data.js";

const { showMoneyInput } = moneyData;

const now = new Date("2026-12-28T18:00:00.000Z");
const bare = {
  id: "show", artistId: "band", type: "gig", title: "Lantern Room Friday", status: "confirmed", startsAt: new Date("2027-01-09T02:00:00.000Z"), currency: "USD",
  participants: [], tasks: [], schedule: [], deals: [], invoices: [], expenses: [], merchSales: [], settlement: null,
  dealType: "guarantee", guaranteeMinor: null, depositMinor: null, depositReceivedMinor: null, balanceReceivedMinor: null
};
const main = { id: "a-main", title: "Main stage", status: "accepted", currency: "USD", offerAmountMinor: 62500, depositMinor: 10000 };
const late = { id: "b-late", title: "Late set", status: "accepted", currency: "USD", offerAmountMinor: 30000, depositMinor: 5000 };
const ticked = (deal, status = "done") => ({ id: `task-${deal.id}`, title: "Check the deposit arrived", status, dueAt: null, sourceKey: `deal-flow:${deal.id}:deposit` });
const paid = (id, paidMinor) => ({ id, totalMinor: 62500, paidMinor, status: "partially_paid", currency: "USD" });

/** The three places that talk about one show's deposit, read from the same record. The newest accepted deal comes first, as in the database query. */
function places(changes) {
  const show = { ...bare, ...changes };
  const readiness = deterministicShowReadiness(show, [], now);
  const dayOf = deterministicEventDayOf(show, readiness, [], now);
  const settleUp = showMoneySummary(showMoneyInput({
    ...show, deals: show.deals.filter((deal) => deal.status === "accepted"), tasks: show.tasks.filter((task) => task.status === "done")
  }), now);
  return {
    suggested: depositToRecord(settleUp.deposit), settleUp: settleUp.deposit.status, settleUpLeft: settleUp.deposit.outstandingMinor, balance: settleUp.balance.dueMinor,
    dayOf: dayOf.depositRemainingMinor, note: dayOf.dealMoneyNote,
    box: readiness.gaps.find((gap) => gap.code === "deposit_unpaid")?.detail ?? null
  };
}
const TICK_ONLY = "The deposit task is checked off, but no amount is recorded.";

test("a finished deposit task settles the deposit in all three places", () => {
  const settled = { settleUp: "settled", settleUpLeft: 0, dayOf: 0, box: null };
  const check = (changes, also = "") => { const { balance: _balance, suggested: _suggested, ...seen } = places(changes); assert.deepEqual(seen, { ...settled, note: TICK_ONLY + also }); };
  check({ deals: [main], tasks: [ticked(main)] });
  // Also when the deposit is saved on the show, whatever the deal says.
  check({ depositMinor: 8000, deals: [{ ...main, depositMinor: null }], tasks: [ticked(main)] });
  check({ depositMinor: 20000, deals: [main], tasks: [ticked(main)] });
  check({ depositMinor: 8000, deals: [{ ...late, currency: "EUR", depositMinor: null }], tasks: [ticked(late)] }, " “Late set” is in EUR, so it isn’t in these USD amounts.");
  // A part payment on an invoice does not bring the question back.
  check({ deals: [{ ...main, invoices: [paid("i", 4000)] }], tasks: [ticked(main)] });
});

test("an open task, another task or another deal's task settles nothing", () => {
  for (const task of [ticked(main, "todo"), ticked(late), { ...ticked(main), sourceKey: "deal-flow:a-main:agreement" }, { ...ticked(main), sourceKey: null }]) {
    const seen = places({ deals: [main], tasks: [task] });
    assert.deepEqual([seen.settleUp, seen.settleUpLeft, seen.dayOf, seen.note], ["due", 10000, 10000, null]);
    assert.equal(seen.box, "USD 100.00 of the deposit isn’t marked paid.");
  }
  const old = { ...late, status: "declined" };
  assert.equal(places({ deals: [main, old], tasks: [ticked(old)] }).dayOf, 10000);
});

test("a short amount recorded under Settle up still shows as short in all three places", () => {
  const seen = places({ deals: [main], tasks: [ticked(main)], depositReceivedMinor: 4000 });
  assert.deepEqual([seen.settleUp, seen.settleUpLeft, seen.dayOf, seen.note, seen.box], ["partial", 6000, 6000, null, "USD 60.00 of the deposit isn’t marked paid."]);
  const settlement = { artistId: "band", status: "draft", currency: "USD", grossMinor: 0, merchAppliedMinor: 0, depositReceivedMinor: 4000 };
  const drafted = places({ deals: [main], tasks: [ticked(main)], settlement });
  assert.deepEqual([drafted.settleUpLeft, drafted.dayOf], [6000, 6000]);
});

test("with two accepted deals a finished task settles that deal only", () => {
  for (const deals of [[main, late], [late, main]]) {
    // The deposit of both deals saved on the show: Settle up asks for the same rest as the other two.
    const one = places({ depositMinor: 15000, guaranteeMinor: 92500, deals, tasks: [ticked(main)] });
    assert.deepEqual([one.settleUp, one.settleUpLeft, one.balance, one.dayOf, one.box], ["partial", 5000, 82500, 5000, "USD 50.00 of the deposit isn’t marked paid."]);
    assert.match(one.note, /The deposit task for “Main stage” is checked off, but no amount is recorded\./);
    // Saved on the show for one deal only: the other deal's deposit is still open, so nothing says settled.
    const less = places({ depositMinor: 10000, deals, tasks: [ticked(main)] });
    assert.deepEqual([less.settleUp, less.settleUpLeft, less.dayOf], ["partial", 5000, 5000]);
    const both = places({ depositMinor: 15000, deals, tasks: [ticked(main), ticked(late)] });
    assert.deepEqual([both.settleUp, both.settleUpLeft, both.dayOf, both.box], ["settled", 0, 0, null]);
    assert.match(both.note, /The deposit tasks for “Main stage” and “Late set” are checked off, but no amount is recorded\./);
    // Loose invoice money may have been for the deal that is checked off, so it does not pay the other one.
    assert.equal(places({ deals, tasks: [ticked(main)], invoices: [paid("i", 5000)] }).dayOf, 5000);
    assert.equal(places({ deals, tasks: [ticked(main)], invoices: [paid("i", 15000)] }).dayOf, 0);
  }
  assert.equal(places({ deals: [main, { ...late, invoices: [paid("i", 5000)] }], tasks: [ticked(main)] }).dayOf, 0);
});

test("saving the amount the deposit form suggests never brings the question back", () => {
  for (const [changes, amount] of [
    [{ deals: [main], tasks: [ticked(main)] }, 10000],
    [{ deals: [main], tasks: [] }, 10000],
    [{ depositMinor: 15000, deals: [main, late], tasks: [ticked(main)] }, 15000]
  ]) {
    assert.equal(places(changes).suggested, amount);
    const saved = places({ ...changes, depositReceivedMinor: amount });
    assert.deepEqual([saved.settleUp, saved.settleUpLeft, saved.dayOf, saved.box], ["paid", 0, 0, null]);
  }
});

test("a finished task in one currency leaves the other currency open", () => {
  const euro = { ...late, currency: "EUR" };
  const seen = places({ deals: [main, euro], tasks: [ticked(main)] });
  assert.deepEqual([seen.dayOf, seen.box], [0, "EUR 50.00 of the deposit isn’t marked paid."]);
  assert.equal(places({ deals: [main, euro], tasks: [ticked(euro)] }).box, "USD 100.00 of the deposit isn’t marked paid.");
});
