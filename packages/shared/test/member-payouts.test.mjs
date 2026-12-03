import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("a payout record needs a real date and a known method, and nothing else", () => {
  const parse = (value) => shared.memberPayoutRecordSchema.safeParse(value);
  assert.equal(parse({ paidOn: "2026-12-03", method: "cash" }).success, true);
  assert.deepEqual(parse({ paidOn: "2026-12-03", method: "check", note: "  Example note " }).data, { paidOn: "2026-12-03", method: "check", note: "Example note" });
  assert.equal(parse({ paidOn: "2026-13-03", method: "cash" }).success, false);
  assert.equal(parse({ paidOn: "2026-12-03", method: "wire" }).success, false);
  assert.equal(parse({ paidOn: "2026-12-03", method: "cash", note: "x".repeat(201) }).success, false);
  assert.equal(parse({ paidOn: "2026-12-03", method: "cash", amountMinor: 100 }).success, false, "the amount always comes from the settlement");
  assert.deepEqual(Object.keys(shared.MEMBER_PAYOUT_METHOD_LABELS), [...shared.MEMBER_PAYOUT_METHODS]);
});

test("payout dates cannot be in the future or before the settlement was finalized", () => {
  assert.equal(shared.memberPayoutDateProblem("2026-12-03", "2026-12-03", "2026-12-01"), null);
  assert.equal(shared.memberPayoutDateProblem("2026-12-04", "2026-12-03", null), "A payout cannot be dated in the future.");
  assert.equal(shared.memberPayoutDateProblem("2026-11-30", "2026-12-03", "2026-12-01"), "A payout cannot be dated before the settlement was finalized.");
});
