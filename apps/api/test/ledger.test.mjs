import assert from "node:assert/strict";
import test from "node:test";
import ledgerModule from "../dist/operations/ledger.service.js";

const { LedgerService, ledgerEntry, ledgerQuery } = ledgerModule;
const bandMemberId = "test-member";
const artistId = "test-band";
const occurredOn = "2026-02-01";
const entry = { bandMemberId, kind: "payment", amountMinor: 100, occurredOn };
const member = { id: bandMemberId, name: '=Test Member, "A"', active: true };
const zero = { earnedMinor: 0, reimbursedMinor: 0, paidMinor: 0, advancedMinor: 0, adjustmentMinor: 0, balanceMinor: 0 };

function fixture() {
  const manual = [
    ["payment", 200, "USD", '=SUM(1,2), "memo"\nnext'],
    ["reimbursement", 500, "USD", "+note"], ["advance", 100, "USD", "-note"],
    ["adjustment", -150, "USD", "@note"], ["adjustment", 10, "usd", "\tnote"],
    ["reimbursement", 900, "CAD", "\rnote"]
  ].map(([kind, amountMinor, currency, note], i) => ({ id: `entry-${i}`, bandMemberId, kind, amountMinor, currency, occurredOn: new Date(occurredOn), note }));
  const splits = [
    ["finalized", "USD", 1000, null], ["finalized", "USD", 500, new Date("2026-02-06")],
    ["draft", "USD", 2000, null], ["finalized", "CAD", 3000, null]
  ].map(([status, currency, amountMinor, paidAt], i) => ({
    id: `split-${i}`, bandMemberId, amountMinor, paidAt,
    settlement: { status, currency, finalizedAt: status === "finalized" ? new Date("2026-02-03") : null, event: { title: 'Example Hall, "Live"' } }
  }));
  return new LedgerService({ client: {
    bandMember: { findMany: async () => [member, { id: "inactive-member", name: "Inactive Test Member", active: false }], findFirst: async () => member },
    memberLedgerEntry: { findMany: async ({ where }) => manual.filter((row) => row.currency.toUpperCase() === where.currency.equals) },
    memberSplit: { findMany: async ({ where }) => splits.filter(({ settlement }) =>
      settlement.status === where.settlement.status && settlement.currency === where.settlement.currency.equals) }
  } });
}

test("ledger summarizes finalized splits and every manual kind in one currency", async () => {
  const ledger = fixture();
  assert.deepEqual(await ledger.summary(artistId, "USD"), [
    { bandMemberId, name: member.name, active: true, earnedMinor: 1500, reimbursedMinor: 500, paidMinor: 700, advancedMinor: 100, adjustmentMinor: -140, balanceMinor: 1060 },
    { bandMemberId: "inactive-member", name: "Inactive Test Member", active: false, ...zero }
  ]);
  assert.equal((await ledger.summary(artistId, "CAD"))[0].balanceMinor, 3900);
  const lines = await ledger.detail(artistId, bandMemberId, "USD");
  assert.deepEqual(lines.map(({ runningBalanceMinor }) => runningBalanceMinor), [-200, 300, 200, 50, 60, 1060, 1560, 1060]);
  assert.deepEqual(lines.slice(-3).map(({ date, kind, manual }) => [date, kind, manual]), [
    ["2026-02-03", "earned", false], ["2026-02-03", "earned", false], ["2026-02-06", "payment", false]
  ]);
});

test("ledger CSV escapes free text and neutralizes formulas while keeping signed numbers numeric", async () => {
  const ledger = fixture();
  const csv = await ledger.csv(artistId, "USD");
  assert.ok(csv.startsWith("date,member,kind,show,amount,running balance,note\r\n"));
  assert.ok(csv.includes(`2026-02-01,"'=Test Member, ""A""",payment,"",-2.00,-2.00,"'=SUM(1,2), ""memo""\nnext"\r\n`));
  assert.ok(csv.includes('earned,"Example Hall, ""Live""",10.00,10.60,""'));
  for (const note of ["+note", "-note", "@note", "\tnote"]) assert.ok(csv.includes(`"'${note}"`));
  assert.ok((await ledger.csv(artistId, "CAD")).includes(`"'\rnote"`));
});

test("ledger validates kind, amount, real calendar date, note and currency", () => {
  assert.deepEqual(ledgerEntry.parse(entry), { ...entry, currency: "USD" });
  assert.deepEqual(ledgerEntry.parse({ ...entry, currency: "cad" }), { ...entry, currency: "CAD" });
  assert.equal(ledgerEntry.parse({ ...entry, kind: "adjustment", amountMinor: -2147483648 }).amountMinor, -2147483648);
  for (const overrides of [
    { bandMemberId: " " }, { kind: "earned" }, { amountMinor: 0 }, { amountMinor: -1 }, { amountMinor: 1.5 },
    { amountMinor: 2147483648 }, { kind: "adjustment", amountMinor: 0 }, { occurredOn: "2026-02-30" },
    { occurredOn: "2026-02-01T00:00:00Z" }, { occurredOn: "0000-01-01" }, { note: "x".repeat(201) },
    { currency: "USDX" }, { currency: "12X" }
  ]) assert.equal(ledgerEntry.safeParse({ ...entry, ...overrides }).success, false, JSON.stringify(overrides));
  assert.deepEqual(ledgerQuery.parse({}), { currency: "USD" });
  assert.deepEqual(ledgerQuery.parse({ currency: "cad" }), { currency: "CAD" });
  assert.equal(ledgerQuery.safeParse({ currency: "USDX" }).success, false);
});
