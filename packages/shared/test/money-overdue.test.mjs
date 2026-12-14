import test from "node:test";
import assert from "node:assert/strict";
import { moneyOverdueCandidates, rankManagerToday, showMoneySummary, todayCanMute, todayKeyKind } from "../dist/index.js";

const NOW = new Date("2026-12-14T15:00:00.000Z");
const at = (day) => new Date(`${day}T12:00:00.000Z`);

const row = (patch = {}, money = {}) => ({
  artistId: "band-a",
  eventId: "e1",
  title: "Lantern Room",
  type: "gig",
  status: "confirmed",
  settlePromptOpen: false,
  summary: showMoneySummary({
    currency: "USD", settled: null,
    plan: { dealType: "guarantee", guaranteeMinor: 50000, bonusMinor: null, doorGrossMinor: null, doorSplitBasisPoints: null },
    merchGrossMinor: null, expenses: [], agentCommissionBasisPoints: null, merchHouseCutBasisPoints: null,
    deposit: { dueMinor: 25000, dueAt: at("2026-12-10"), receivedMinor: null, receivedAt: null },
    balance: { dueAt: null, receivedMinor: null, receivedAt: null },
    showDate: at("2026-12-20"),
    ...money
  }, NOW),
  ...patch
});

test("an overdue deposit is one Today item that only links to the show", () => {
  const [item, ...rest] = moneyOverdueCandidates("band-a", [row()], NOW);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [item.kind, item.key, item.title, item.href, item.dueOn, item.urgency, item.action],
    ["money_overdue", "money_overdue:deposit:e1", "Deposit overdue: Lantern Room", "/operations/events/e1#money", "2026-12-10", 4, undefined]
  );
  assert.match(item.detail, /\$250\.00 was due 2026-12-10/);
  assert.equal(todayKeyKind(item.key), "money_overdue");
  assert.equal(todayCanMute("money_overdue"), true);
});

test("cancelled, non-gig, other-band and finalized shows stay quiet", () => {
  assert.deepEqual(moneyOverdueCandidates("band-a", [
    row({ status: "cancelled" }),
    row({ type: "rehearsal" }),
    row({ artistId: "band-b" }),
    row({}, { settled: { status: "finalized", grossMinor: 50000, merchAppliedMinor: 0, depositReceivedMinor: null } })
  ], NOW), []);
});

test("an overdue balance defers to the settle prompt for the same show", () => {
  const money = { showDate: at("2026-12-01"), deposit: { dueMinor: null, dueAt: null, receivedMinor: null, receivedAt: null } };
  assert.deepEqual(moneyOverdueCandidates("band-a", [row({}, money)], NOW).map((item) => item.key), ["money_overdue:balance:e1"]);
  assert.deepEqual(moneyOverdueCandidates("band-a", [row({ settlePromptOpen: true }, money)], NOW), []);
});

test("duplicate rows collapse when Today ranks them", () => {
  const list = rankManagerToday(moneyOverdueCandidates("band-a", [row(), row()], NOW));
  assert.equal(list.items.length, 1);
});
