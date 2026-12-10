import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const gross = (deal) => shared.settlementDealGross(deal);

test("each deal type works the band's gross out in whole cents", () => {
  assert.deepEqual(gross({ type: "guarantee", guaranteeMinor: 50000, depositReceivedMinor: 10000 }),
    { ok: true, doorNetMinor: 0, doorShareMinor: 0, dealGrossMinor: 50000, versusPaid: null, dueAtShowMinor: 40000, depositOverMinor: 0 });
  // 1,234.57 door less 234.56 costs = 1,000.01; 70% = 700.007 -> 700.00 (rounded down, never up).
  const door = gross({ type: "door_split", doorGrossMinor: 123457, doorCostsMinor: 23456, doorSplitBasisPoints: 7000 });
  assert.deepEqual([door.doorNetMinor, door.doorShareMinor, door.dealGrossMinor, door.dueAtShowMinor], [100001, 70000, 70000, 70000]);
  assert.equal(gross({ type: "door_split", doorGrossMinor: 1, doorSplitBasisPoints: 3333 }).doorShareMinor, 0);
  assert.equal(gross({ type: "door_split", doorGrossMinor: 10000, doorCostsMinor: 25000, doorSplitBasisPoints: 10000 }).doorNetMinor, 0, "costs above the door never go negative");

  const versusGuarantee = gross({ type: "guarantee_vs_door", guaranteeMinor: 40000, doorGrossMinor: 50000, doorSplitBasisPoints: 6000 });
  assert.deepEqual([versusGuarantee.dealGrossMinor, versusGuarantee.versusPaid], [40000, "guarantee"]);
  const versusDoor = gross({ type: "guarantee_vs_door", guaranteeMinor: 40000, doorGrossMinor: 90000, doorSplitBasisPoints: 6000 });
  assert.deepEqual([versusDoor.dealGrossMinor, versusDoor.versusPaid], [54000, "door"]);
  const tie = gross({ type: "guarantee_vs_door", guaranteeMinor: 30000, doorGrossMinor: 50000, doorSplitBasisPoints: 6000 });
  assert.deepEqual([tie.dealGrossMinor, tie.versusPaid], [30000, "guarantee"], "a tie pays the guarantee");

  const plus = gross({ type: "guarantee_plus_door", guaranteeMinor: 20000, doorGrossMinor: 33333, doorCostsMinor: 0, doorSplitBasisPoints: 5000, depositReceivedMinor: 50000 });
  assert.deepEqual([plus.doorShareMinor, plus.dealGrossMinor, plus.dueAtShowMinor, plus.depositOverMinor], [16666, 36666, 0, 13334]);

  assert.equal(gross({ type: "guarantee", guaranteeMinor: 50000, doorGrossMinor: 99999, doorSplitBasisPoints: 10000 }).dealGrossMinor, 50000, "door figures do not leak into a flat guarantee");
  assert.equal(gross({ type: "door_split", guaranteeMinor: 99999, doorGrossMinor: 10000, doorSplitBasisPoints: 5000 }).dealGrossMinor, 5000, "a guarantee does not leak into a door deal");
  assert.deepEqual(gross({ type: "guarantee_plus_door", guaranteeMinor: shared.MONEY_MINOR_MAX, doorGrossMinor: 100, doorSplitBasisPoints: 10000 }),
    { ok: false, reason: "The deal total is larger than StoryBoard can record." });
});

test("deal terms need the figures their type uses, in range, and nothing extra", () => {
  const parse = (deal) => shared.settlementDealSchema.safeParse(deal);
  assert.equal(parse({ type: "guarantee" }).success, false);
  assert.equal(parse({ type: "guarantee", guaranteeMinor: 0 }).success, true);
  assert.equal(parse({ type: "door_split", doorGrossMinor: 100 }).success, false, "needs a share");
  assert.equal(parse({ type: "door_split", doorSplitBasisPoints: 5000 }).success, false, "needs the door take");
  assert.equal(parse({ type: "guarantee_vs_door", guaranteeMinor: 1, doorGrossMinor: 1, doorSplitBasisPoints: 10001 }).success, false);
  assert.equal(parse({ type: "guarantee", guaranteeMinor: -1 }).success, false);
  assert.equal(parse({ type: "guarantee", guaranteeMinor: 1.5 }).success, false);
  assert.equal(parse({ type: "guarantee", guaranteeMinor: 1, extra: true }).success, false);
  assert.equal(parse({ type: "flat", guaranteeMinor: 1 }).success, false);
  const save = (value) => shared.settlementSheetSaveSchema.safeParse(value);
  assert.equal(save({ deal: { type: "guarantee", guaranteeMinor: 1 } }).success, true);
  assert.equal(save({ deal: { type: "guarantee", guaranteeMinor: 1 }, splits: [{ bandMemberId: "a", basisPoints: 9999 }] }).success, false);
  assert.equal(save({ deal: { type: "guarantee", guaranteeMinor: 1 }, splits: [{ bandMemberId: "a", basisPoints: 10000 }] }).success, true);
  assert.equal(save({ deal: { type: "guarantee", guaranteeMinor: 1 }, currency: "USDX" }).success, false);
});

test("default member splits apply only when active members add up to exactly 100%", () => {
  const member = (id, bp, active = true) => ({ id, active, defaultSplitBasisPoints: bp });
  assert.deepEqual(shared.defaultMemberSplits([member("a", 5000), member("b", 5000), member("c", 2500, false), member("d", null)]),
    { ok: true, splits: [{ bandMemberId: "a", basisPoints: 5000 }, { bandMemberId: "b", basisPoints: 5000 }] });
  assert.deepEqual(shared.defaultMemberSplits([member("a", 6000), member("b", 3000)]),
    { ok: false, reason: "Active members' default splits add up to 90%, not 100%. Choose the splits on this sheet." });
  assert.equal(shared.defaultMemberSplits([member("a", null), member("b", 10000, false)]).ok, false);
});

test("an approved flat bonus is added after the door or guarantee calculation", () => {
  const deal = { type: "guarantee_vs_door", guaranteeMinor: 40000,
    doorGrossMinor: 100000, doorSplitBasisPoints: 5000, bonusMinor: 7501, depositReceivedMinor: 10000 };
  const result = gross(deal);
  assert.deepEqual([result.dealGrossMinor, result.versusPaid, result.dueAtShowMinor], [57501, "door", 47501]);
  assert.equal(shared.settlementDealSchema.safeParse({ ...deal, bonusMinor: -1 }).success, false);
  assert.equal(gross({ type: "guarantee", guaranteeMinor: shared.MONEY_MINOR_MAX, bonusMinor: 1 }).ok, false);
});
