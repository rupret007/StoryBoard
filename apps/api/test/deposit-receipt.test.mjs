import test from "node:test";
import assert from "node:assert/strict";
import { deterministicShowReadiness } from "../dist/operations/event-readiness.js";
import { deterministicEventDayOf } from "../dist/operations/event-day-of.js";

const now = new Date("2026-12-28T18:00:00.000Z");
const bare = { id: "show", artistId: "band", title: "Lantern Room Friday", status: "confirmed", startsAt: new Date("2027-01-09T02:00:00.000Z"), currency: "USD", participants: [], tasks: [], schedule: [], deals: [], invoices: [] };
const main = { id: "a-main", title: "Main stage", status: "accepted", currency: "USD", offerAmountMinor: 62500, depositMinor: 10000 };
const late = { id: "b-late", title: "Late set", status: "accepted", currency: "USD", offerAmountMinor: 30000, depositMinor: 5000 };
const invoice = (id, paidMinor, currency = "USD", status = "partially_paid") => ({ id, totalMinor: 62500, paidMinor, status, currency });
const ONCE = /Deposit money under Settle up and on an invoice counts once, using the larger amount\. If they were separate payments, record the total under Settle up\./;

function money(changes) {
  const show = { ...bare, ...changes };
  const readiness = deterministicShowReadiness(show, [], now);
  const dayOf = deterministicEventDayOf(show, readiness, [], now);
  return { left: dayOf.depositRemainingMinor, paid: dayOf.recordedPaidMinor, note: dayOf.dealMoneyNote, gap: readiness.gaps.find((gap) => gap.code === "deposit_unpaid")?.detail ?? null };
}

test("a deposit recorded under Settle up with no invoice is not asked for again", () => {
  assert.deepEqual(money({ deals: [main], depositReceivedMinor: 10000 }), { left: 0, paid: 10000, note: null, gap: null });
  // Also with the deposit on the show itself and no deal.
  assert.deepEqual(money({ depositMinor: 8000, depositReceivedMinor: 8000 }), { left: 0, paid: 8000, note: null, gap: null });
});

test("a part of the deposit leaves the rest open", () => {
  assert.deepEqual(money({ deals: [main], depositReceivedMinor: 4000 }), { left: 6000, paid: 4000, note: null, gap: "USD 60.00 of the deposit isn’t marked paid." });
});

test("the same deposit on an invoice and under Settle up counts once", () => {
  for (const place of [{ invoices: [invoice("i", 10000)], deals: [main] }, { deals: [{ ...main, invoices: [invoice("i", 10000)] }] }]) {
    assert.deepEqual(money({ ...place, depositReceivedMinor: 10000 }), { left: 0, paid: 10000, note: null, gap: null });
  }
  const half = money({ deals: [main], invoices: [invoice("i", 5000)], depositReceivedMinor: 5000 });
  assert.equal(half.left, 5000);
  assert.equal(half.paid, 5000);
  assert.match(half.note, ONCE);
  assert.equal(half.gap, "USD 50.00 of the deposit isn’t marked paid.");
  // Two separate halves: recording the total under Settle up, as the note says, clears it.
  assert.deepEqual(money({ deals: [main], invoices: [invoice("i", 5000)], depositReceivedMinor: 10000 }), { left: 0, paid: 10000, note: null, gap: null });
  // The record that got further wins, in either place.
  assert.equal(money({ deals: [main], invoices: [invoice("i", 3000)], depositReceivedMinor: 7000 }).left, 3000);
  assert.equal(money({ deals: [main], invoices: [invoice("i", 7000)], depositReceivedMinor: 3000 }).left, 3000);
});

test("with two accepted deals the receipt is the deposit money of the whole show", () => {
  const paidMain = { ...main, invoices: [invoice("i", 62500, "USD", "paid")] };
  for (const order of [(rows) => rows, (rows) => [...rows].reverse()]) {
    assert.equal(money({ deals: order([main, late]), depositReceivedMinor: 15000 }).left, 0);
    assert.equal(money({ deals: order([main, late]), depositReceivedMinor: 10000 }).left, 5000);
    assert.equal(money({ deals: order([paidMain, late]), depositReceivedMinor: 10000 }).left, 5000);
    assert.equal(money({ deals: order([paidMain, late]), depositReceivedMinor: 15000 }).left, 0);
  }
});

test("a declined deal's payment and the receipt stay apart", () => {
  const old = { ...late, id: "c-old", status: "declined", invoices: [invoice("i", 90000, "USD", "paid")] };
  const part = money({ deals: [main, old], depositReceivedMinor: 4000 });
  assert.equal(part.left, 6000);
  assert.doesNotMatch(part.note ?? "", ONCE);
  assert.equal(money({ deals: [main, old], depositReceivedMinor: 10000 }).left, 0);
});

test("a deposit on the settlement counts, a voided settlement does not, and the show's own receipt wins", () => {
  const settlement = { artistId: "band", status: "draft", currency: "USD", grossMinor: 0, merchAppliedMinor: 0, depositReceivedMinor: 10000 };
  assert.equal(money({ deals: [main], settlement }).left, 0);
  assert.equal(money({ deals: [main], settlement: { ...settlement, status: "voided" } }).left, 10000);
  assert.equal(money({ deals: [main], settlement: { ...settlement, artistId: "other" } }).left, 10000);
  assert.equal(money({ deals: [main], settlement, depositReceivedMinor: 4000 }).left, 6000);
});

test("a receipt counts only in the currency Settle up shows it in", () => {
  const euro = money({ deals: [{ ...late, currency: "EUR" }], depositReceivedMinor: 5000 });
  assert.equal(euro.gap, "EUR 50.00 of the deposit isn’t marked paid.");
  const settlement = { artistId: "band", status: "draft", currency: "EUR", grossMinor: 90000, merchAppliedMinor: 0, depositReceivedMinor: null };
  const settled = money({ deals: [main], depositReceivedMinor: 10000, settlement });
  assert.deepEqual([settled.left, settled.paid], [10000, 0]);
});

test("the balance recorded under Settle up shows as paid but does not stand in for the deposit", () => {
  assert.deepEqual(money({ deals: [main], depositReceivedMinor: 10000, balanceReceivedMinor: 52500 }), { left: 0, paid: 62500, note: null, gap: null });
  assert.equal(money({ deals: [main], balanceReceivedMinor: 52500 }).left, 10000);
});
