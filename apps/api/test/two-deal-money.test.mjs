import test from "node:test";
import assert from "node:assert/strict";
import { deterministicShowReadiness } from "../dist/operations/event-readiness.js";
import { deterministicEventDayOf } from "../dist/operations/event-day-of.js";

const now = new Date("2026-12-28T18:00:00.000Z");
const bare = { id: "show", title: "Lantern Room Friday", status: "confirmed", startsAt: new Date("2027-01-09T02:00:00.000Z"), currency: "USD", participants: [], tasks: [], schedule: [], deals: [], invoices: [] };
const main = { id: "a-main", title: "Main stage", status: "accepted", currency: "USD", offerAmountMinor: 62500, depositMinor: 10000 };
const late = { id: "b-late", title: "Late set", status: "accepted", currency: "USD", offerAmountMinor: 30000, depositMinor: 5000 };
const declined = { id: "c-old", title: "Old offer", status: "declined", currency: "USD", offerAmountMinor: 90000, depositMinor: 50000 };
const paid = (id, paidMinor, currency = "USD", status = "partially_paid") => ({ id, totalMinor: 62500, paidMinor, status, currency });

/** Both orders of the deals must give the same page. Returns that page's money. */
function money(deals, changes = {}) {
  const [one, other] = [deals, [...deals].reverse()].map((rows) => {
    const show = { ...bare, ...changes, deals: rows };
    const readiness = deterministicShowReadiness(show, [], now);
    return { readiness, dayOf: deterministicEventDayOf(show, readiness, [], now) };
  });
  assert.deepEqual(one, other);
  const { dayOf, readiness } = one;
  return { fee: dayOf.expectedFeeMinor, deposit: dayOf.expectedDepositMinor, left: dayOf.depositRemainingMinor, note: dayOf.dealMoneyNote ?? null, gap: readiness.gaps.find((gap) => gap.code === "deposit_unpaid")?.detail ?? null };
}

test("two accepted deals add up and a declined deal is left out, in both orders", () => {
  assert.deepEqual(money([main, late, declined]), {
    fee: 92500, deposit: 15000, left: 15000,
    note: "This show has 2 accepted deals. The fee and deposit shown add them up.",
    gap: "USD 150.00 of the deposit isn’t marked paid."
  });
});

test("a declined or open deal alone asks for no deposit", () => {
  for (const status of ["declined", "negotiating"]) assert.deepEqual(money([{ ...declined, status }]), { fee: null, deposit: 0, left: 0, note: null, gap: null });
});

test("money paid on one deal does not hide the other deal's open deposit", () => {
  const all = money([{ ...main, invoices: [paid("i", 62500, "USD", "paid")] }, late]);
  assert.equal(all.left, 5000);
  assert.match(all.note, /add them up\. Money paid on one deal doesn’t count toward another deal’s deposit\.$/);
  assert.equal(all.gap, "USD 50.00 of the deposit isn’t marked paid.");
  const loose = money([main, late], { invoices: [paid("i", 15000)] });
  assert.equal(loose.left, 0);
  assert.equal(loose.gap, null);
  // The same invoice on the show and on its deal is one payment.
  const shared = paid("i", 10000);
  assert.equal(money([{ ...main, invoices: [shared] }, late], { invoices: [shared] }).left, 5000);
});

test("money paid on a declined deal does not clear an accepted deal's deposit", () => {
  const old = paid("i", 90000, "USD", "paid");
  for (const changes of [{}, { invoices: [old] }]) {
    const two = money([main, late, { ...declined, invoices: [old] }], changes);
    assert.equal(two.left, 15000);
    assert.equal(two.gap, "USD 150.00 of the deposit isn’t marked paid.");
    assert.match(two.note, /Money paid on one deal doesn’t count toward another deal’s deposit\.$/);
    const one = money([main, { ...declined, invoices: [old] }], changes);
    assert.equal(one.left, 10000);
    assert.equal(one.note, "Money paid on one deal doesn’t count toward another deal’s deposit.");
  }
  // A dollar invoice on a deal in euros is still that deal's money.
  assert.equal(money([main, { ...late, currency: "EUR", invoices: [old] }]).left, 10000);
  // With no accepted deal the show's own deposit is met by any payment, as before.
  assert.equal(money([{ ...declined, invoices: [old] }], { depositMinor: 8000 }).left, 0);
});

test("a deal without a fee is named instead of passing a part for the whole", () => {
  const result = money([main, { ...late, offerAmountMinor: null }]);
  assert.equal(result.fee, 62500);
  assert.equal(result.note, "This show has 2 accepted deals. The deposit shown adds them up. “Late set” has no fee yet.");
});

test("a deal in another currency is named, not added, and its open deposit still counts as open", () => {
  const result = money([main, { ...late, currency: "EUR" }]);
  assert.deepEqual([result.fee, result.deposit, result.left], [62500, 10000, 10000]);
  assert.equal(result.note, "This show has 2 accepted deals. “Late set” is in EUR, so it isn’t in these USD amounts.");
  assert.equal(result.gap, "USD 100.00 and EUR 50.00 of the deposit isn’t marked paid.");
  assert.equal(money([main], { invoices: [paid("i", 10000, "EUR", "paid")] }).left, 10000);
});

test("one accepted deal, or none, reads as before", () => {
  assert.deepEqual(money([main]), { fee: 62500, deposit: 10000, left: 10000, note: null, gap: "USD 100.00 of the deposit isn’t marked paid." });
  assert.deepEqual(money([], { guaranteeMinor: 40000, depositMinor: 8000 }), { fee: 40000, deposit: 8000, left: 8000, note: null, gap: "USD 80.00 of the deposit isn’t marked paid." });
  assert.equal(money([main], { depositMinor: 20000 }).deposit, 20000);
});
