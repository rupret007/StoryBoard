import test from "node:test";
import assert from "node:assert/strict";
import { SHOW_INVOICE_NOTICE, buildShowInvoiceDraft, showMoneySummary } from "../dist/index.js";

const NOW = new Date("2026-12-14T15:00:00.000Z");
const at = (day) => new Date(`${day}T12:00:00.000Z`);

const terms = { dealType: "guarantee", guaranteeMinor: 50000, bonusMinor: null, doorGrossMinor: null, doorSplitBasisPoints: null };

function draft(patch = {}, money = {}) {
  const plan = { ...terms, ...patch.terms };
  const summary = showMoneySummary({
    currency: "USD", settled: null, plan, merchGrossMinor: 4000, expenses: [{ category: "gas", amountMinor: 900, currency: "USD" }],
    agentCommissionBasisPoints: 1000, merchHouseCutBasisPoints: null,
    deposit: { dueMinor: 20000, dueAt: at("2026-12-18"), receivedMinor: null, receivedAt: null },
    balance: { dueAt: null, receivedMinor: null, receivedAt: null },
    showDate: at("2026-12-20"),
    ...money
  }, NOW);
  return buildShowInvoiceDraft({
    kind: "invoice", eventId: "cmexample00abc123", bandName: "The Paper Kites Club",
    show: { title: "Lantern Room", startsAt: at("2026-12-20") },
    venue: { name: "Lantern Room", address: "1 Example Way", primaryContact: { name: "Venue Booker", email: "booker@example.test" } },
    contact: { name: "Event Contact", email: null },
    buyer: null,
    ...patch,
    terms: plan,
    summary
  }, NOW);
}

test("an invoice draft bills the deal pay, never merch, expenses or commission", () => {
  const value = draft();
  assert.equal(value.draft, true);
  assert.equal(value.notice, SHOW_INVOICE_NOTICE);
  assert.equal(value.number, "SB-20261220-ABC123");
  assert.deepEqual(value.lineItems, [{ label: "Performance guarantee", amountMinor: 50000 }]);
  assert.deepEqual([value.totalMinor, value.balanceMinor, value.depositDueOn, value.balanceDueOn], [50000, 50000, "2026-12-18", "2026-12-20"]);
  assert.equal(value.payee.name, "The Paper Kites Club");
});

test("bill-to falls back from deal buyer to show contact to venue booker", () => {
  assert.deepEqual(draft().billTo, { name: "Event Contact", organization: "Lantern Room", email: "booker@example.test", address: "1 Example Way" });
  assert.equal(draft({ buyer: { name: "Deal Buyer", email: "buyer@example.test" } }).billTo.name, "Deal Buyer");
  const nobody = draft({ venue: null, contact: null });
  assert.equal(nobody.billTo.email, null);
  assert.ok(nobody.missing.includes("No bill-to email on the deal, contact or venue."));
});

test("lines follow the deal type and receipts are taken off", () => {
  const door = { doorGrossMinor: 100000, doorSplitBasisPoints: 7000 };
  const labels = (patch) => draft({ terms: patch }).lineItems.map((line) => line.label);
  assert.deepEqual(labels({ dealType: "door_split", guaranteeMinor: null, ...door }), ["Door share (estimate)"]);
  assert.deepEqual(labels({ dealType: "guarantee_vs_door", ...door }), ["Door share (estimate)"]);
  assert.deepEqual(labels({ dealType: "guarantee_plus_door", bonusMinor: 100, ...door }), ["Performance guarantee", "Door share (estimate)", "Bonus"]);
  const received = draft({}, { deposit: { dueMinor: 20000, dueAt: null, receivedMinor: 20000, receivedAt: NOW } });
  assert.deepEqual(received.lineItems.at(-1), { label: "Less deposit received", amountMinor: -20000 });
  assert.equal(received.balanceMinor, 30000);
  assert.match(received.email.body, /Less deposit received: -\$200\.00/);
  assert.match(received.email.body, /Balance due: \$300\.00, due 2026-12-20/);
});

test("a deposit request asks only for what is outstanding", () => {
  const value = draft({ kind: "deposit_request" });
  assert.equal(value.number, "SB-20261220-ABC123-D");
  assert.deepEqual(value.lineItems, [{ label: "Show deposit", amountMinor: 20000 }]);
  assert.equal(value.balanceMinor, null);
  assert.match(value.email.subject, /^Deposit request SB-20261220-ABC123-D: Lantern Room/);
  const paid = draft({ kind: "deposit_request" }, { deposit: { dueMinor: 20000, dueAt: null, receivedMinor: 20000, receivedAt: NOW } });
  assert.deepEqual([paid.totalMinor, paid.lineItems], [null, []]);
  assert.ok(paid.missing.includes("The deposit is already recorded as received."));
});

test("incomplete terms show no total", () => {
  const value = draft({ terms: { dealType: null } });
  assert.equal(value.totalMinor, null);
  assert.deepEqual(value.lineItems, []);
  assert.doesNotMatch(value.email.body, /NaN|undefined|null/);
});

test("email text carries no link, payment button or claim that anything was sent", () => {
  for (const kind of ["invoice", "deposit_request"]) {
    const { email } = draft({ kind });
    assert.doesNotMatch(`${email.subject}\n${email.body}`, /https?:|mailto:|www\.|pay here|\bsent\b|unsubscribe/i);
  }
});
