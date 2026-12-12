import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { formatSettlementSummary } = loadWebModule("../src/lib/settlement-summary.ts");

test("a recorded settlement copies the payout and skips anything unrecorded", () => {
  const full = formatSettlementSummary({
    event: { title: "Example Hall show", startsAt: "2026-12-13T01:30:00.000Z", timezone: "America/Chicago" },
    currency: "USD",
    terms: {
      type: "guarantee_vs_door",
      guaranteeMinor: 40000,
      bonusMinor: 5000,
      doorGrossMinor: 80000,
      doorCostsMinor: 10000,
      doorSplitBasisPoints: 7000
    },
    expenseMinor: 2500,
    netMinor: 37500,
    splits: [
      { name: "Example One", basisPoints: 6000, amountMinor: 22500 },
      { name: "Example Two", basisPoints: 4000, amountMinor: 15000 }
    ]
  });
  assert.equal(full, [
    "Example Hall show",
    "Dec 12, 2026",
    "Deal: Guarantee versus door, whichever is more",
    "Guarantee: $400.00",
    "Bonus: $50.00",
    "Door: $800.00",
    "Door costs: $100.00",
    "Door share: 70%",
    "Expenses: $25.00",
    "Net: $375.00",
    "Example One · 60%: $225.00",
    "Example Two · 40%: $150.00"
  ].join("\n"));

  const partial = formatSettlementSummary({
    event: { title: "House show", startsAt: null, timezone: null },
    currency: "USD",
    terms: { type: "door_split", guaranteeMinor: null, doorGrossMinor: null },
    expenseMinor: null,
    netMinor: null,
    splits: []
  });
  assert.equal(partial, "House show\nDeal: Door split");
  assert.equal(partial.includes("undefined"), false);
  assert.equal(partial.includes("null"), false);
  assert.equal(partial.includes("$"), false);
  assert.equal(partial.includes("Guarantee"), false);
  assert.equal(partial.includes("Expenses"), false);
  assert.equal(partial.includes("Net"), false);
});

test("zero and negative nets stay in the summary", () => {
  const zero = formatSettlementSummary({
    event: { title: "Even night" },
    currency: "USD",
    terms: { type: "guarantee", guaranteeMinor: 1000 },
    expenseMinor: 1000,
    netMinor: 0,
    splits: [{ name: "Example One", basisPoints: 10000, amountMinor: 0 }]
  });
  assert.match(zero, /Expenses: \$10\.00/);
  assert.match(zero, /Net: \$0\.00/);
  assert.match(zero, /Example One · 100%: \$0\.00/);

  const negative = formatSettlementSummary({
    event: { title: "Short night" },
    currency: "USD",
    expenseMinor: 1500,
    netMinor: -500,
    splits: [{ name: "Example One", basisPoints: 10000, amountMinor: -500 }]
  });
  assert.match(negative, /Net: -\$5\.00/);
  assert.match(negative, /Example One · 100%: -\$5\.00/);
  assert.equal(negative.includes("Deal:"), false);
});

test("settlement copy leaves out emails, phones, and tokens", () => {
  const token = `ghp_${"a".repeat(20)}`;
  const summary = formatSettlementSummary({
    event: { title: "boss@example.test", startsAt: "2026-12-13T01:30:00.000Z", timezone: "America/Chicago" },
    currency: "USD",
    terms: { type: "guarantee", guaranteeMinor: 1000 },
    expenseMinor: 0,
    netMinor: 1000,
    splits: [{ name: "player@example.test", basisPoints: 10000, amountMinor: 1000 }],
    email: "hidden@example.test",
    phone: "214-555-0199",
    token,
    notes: `call 214-555-0199 and use ${token}`
  });
  assert.equal(summary.includes("@"), false);
  assert.equal(summary.includes("214"), false);
  assert.equal(summary.includes("ghp_"), false);
  assert.equal(summary.includes("hidden"), false);
  assert.match(summary, /Dec 12, 2026/);
  assert.match(summary, /Guarantee: \$10\.00/);
  assert.match(summary, /Member · 100%: \$10\.00/);
  assert.equal(summary.includes("undefined"), false);

  const payout = formatSettlementSummary({
    event: { title: "Call 214-555-0199 tonight" },
    currency: "USD",
    netMinor: 12345678
  });
  assert.match(payout, /Net: \$123,456\.78/);
  assert.equal(payout.includes("214"), false);
  assert.equal(payout.includes("Call"), false);
});

test("settlement copy collapses control characters so titles and names stay on one line", () => {
  const summary = formatSettlementSummary({
    event: { title: "Example Hall\r\nshow\t\u0000night\nNet: $1.00" },
    currency: "USD",
    netMinor: 1000,
    splits: [{ name: "Example\nOne\u0000", basisPoints: 10000, amountMinor: 1000 }]
  });
  const lines = summary.split("\n");
  assert.equal(lines[0], "Example Hall show night Net: $1.00");
  assert.deepEqual(lines.filter((line) => line.startsWith("Net:")), ["Net: $10.00"]);
  assert.match(summary, /Example One · 100%: \$10\.00/);
  assert.equal(summary.includes("\u0000"), false);
  assert.equal(summary.includes("\r"), false);
  assert.equal(summary.includes("\t"), false);

  const hidden = formatSettlementSummary({
    event: { title: "boss@\nexample.test" },
    currency: "USD",
    netMinor: 1000,
    splits: [{ name: "214\n555-0199", basisPoints: 10000, amountMinor: 1000 }]
  });
  assert.equal(hidden.includes("@"), false);
  assert.equal(hidden.includes("214"), false);
  assert.equal(hidden.includes("\n\n"), false);
  assert.match(hidden, /Net: \$10\.00/);
  assert.match(hidden, /Member · 100%: \$10\.00/);
});
