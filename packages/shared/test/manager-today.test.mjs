import test from "node:test";
import assert from "node:assert/strict";
import {
  MANAGER_TODAY_KINDS,
  MANAGER_TODAY_LIMIT,
  MANAGER_TODAY_WEIGHTS,
  managerTodayPrepareSchema,
  rankManagerToday
} from "../dist/index.js";

const candidate = (kind, key = kind, patch = {}) => ({ kind, key, title: key, detail: "", href: "/", ...patch });

test("Today ranks by kind weight, then urgency, then key, and numbers the ranks", () => {
  const list = rankManagerToday([
    candidate("overdue_tasks", "overdue_tasks", { urgency: 9 }),
    candidate("offer_waiting", "offer_waiting:b", { urgency: 2 }),
    candidate("offer_waiting", "offer_waiting:a", { urgency: 2 }),
    candidate("offer_waiting", "offer_waiting:c", { urgency: 7 }),
    candidate("reconcile_approvals")
  ]);
  assert.deepEqual(list.items.map((item) => item.key), [
    "reconcile_approvals", "offer_waiting:c", "offer_waiting:a", "offer_waiting:b", "overdue_tasks"
  ]);
  assert.deepEqual(list.items.map((item) => item.rank), [1, 2, 3, 4, 5]);
  assert.equal(list.hiddenCount, 0);
});

test("urgency never lifts an item above a heavier kind", () => {
  for (let i = 0; i < MANAGER_TODAY_KINDS.length - 1; i += 1) {
    for (const lighter of MANAGER_TODAY_KINDS) {
      const heavier = MANAGER_TODAY_KINDS[i];
      if (MANAGER_TODAY_WEIGHTS[lighter] >= MANAGER_TODAY_WEIGHTS[heavier]) continue;
      const [first] = rankManagerToday([candidate(lighter, "z", { urgency: 1e9 }), candidate(heavier, "y", { urgency: -5 })]).items;
      assert.equal(first.kind, heavier, `${heavier} over ${lighter}`);
    }
  }
  const weights = Object.values(MANAGER_TODAY_WEIGHTS);
  assert.equal(new Set(weights).size, weights.length, "each kind has its own weight");
});

test("the list is capped at seven, duplicates collapse and the rest is counted", () => {
  const many = Array.from({ length: 12 }, (_, index) => candidate("offer_waiting", `offer_waiting:${String(index).padStart(2, "0")}`));
  const list = rankManagerToday([...many, many[0]]);
  assert.equal(MANAGER_TODAY_LIMIT, 7);
  assert.equal(list.items.length, 7);
  assert.equal(list.hiddenCount, 5);
  assert.equal(rankManagerToday(many, 50).items.length, 7, "callers cannot widen the cap");
  assert.equal(rankManagerToday(many, 3).items.length, 3);
  assert.deepEqual(rankManagerToday([]), { items: [], hiddenCount: 0, limit: 7 });
});

test("prepare accepts only the two approval-creating actions", () => {
  assert.ok(managerTodayPrepareSchema.safeParse({ type: "prepare_follow_ups" }).success);
  assert.ok(managerTodayPrepareSchema.safeParse({ type: "prepare_campaign", campaignId: "c1" }).success);
  for (const body of [
    {}, { type: "send" }, { type: "prepare_campaign" }, { type: "prepare_campaign", campaignId: "" },
    { type: "prepare_follow_ups", execute: true }, { type: "prepare_campaign", campaignId: "c1", recipientIds: ["r1"] }
  ]) {
    assert.equal(managerTodayPrepareSchema.safeParse(body).success, false, JSON.stringify(body));
  }
});
