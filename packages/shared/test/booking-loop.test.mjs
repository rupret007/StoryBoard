import assert from "node:assert/strict";
import test from "node:test";
import shared from "../dist/index.js";

const { buildBookingLoop } = shared;

const empty = {
  artistId: "test-band", replyCount: 0, campaignFollowUpCount: 0, pipelineFollowUpCount: 0,
  targets: [], hasPitchTemplate: false, hasReadyProspect: false, pendingPitchCount: 0
};
const targets = [{ id: "example-hall", kind: "venue", name: "Example Hall", city: "Example City", fitScore: 91 }];

test("the weekly loop keeps its checklist order and highlights the next actionable step", () => {
  const input = { ...empty, targets, hasPitchTemplate: true, pendingPitchCount: 2 };
  const plan = buildBookingLoop({ ...input, replyCount: 3, pipelineFollowUpCount: 1 });
  assert.deepEqual(plan.steps.map(({ id }) => id), ["replies", "follow-ups", "targets", "draft", "approvals"]);
  assert.equal(plan.nextStepId, "replies");
  assert.equal(buildBookingLoop({ ...input, campaignFollowUpCount: 1 }).nextStepId, "follow-ups");
  assert.equal(buildBookingLoop(input).nextStepId, "targets");
  assert.equal(buildBookingLoop({ ...input, hasReadyProspect: true }).nextStepId, "draft");
  assert.equal(buildBookingLoop({ ...input, targets: [] }).nextStepId, "approvals");
  assert.equal(buildBookingLoop(empty).nextStepId, null);
});

test("the target shortlist uses recorded fit scores and stops at ten", () => {
  const unrated = { ...targets[0], id: "test-room", fitScore: null };
  const venues = Array.from({ length: 11 }, (_, i) => ({ ...targets[0], id: `example-hall-${i}`, fitScore: i - 11 }));
  const plan = buildBookingLoop({ ...empty, targets: [unrated, ...venues] });
  assert.equal(plan.steps.find(({ id }) => id === "targets").count, 10);
  assert.deepEqual(plan.targets.map(({ fitScore }) => fitScore), [-1, -2, -3, -4, -5, -6, -7, -8, -9, -10]);
  assert.equal(venues[0].fitScore, -11);
});

test("pipeline steps interleave with the existing checklist and cap previews without capping counts", () => {
  const keys = ["offers", "holds", "advance", "settle", "stalled"];
  const items = Array.from({ length: 7 }, (_, i) => ({
    id: `example-${i}`, label: "Example Hall", detail: "Example detail", href: "/booking"
  }));
  const pipeline = Object.fromEntries(keys.map((key) => [key, { count: 7, items, href: "/booking" }]));
  pipeline.offers = { ...pipeline.offers, count: 0, items: [] };
  const plan = buildBookingLoop({ ...empty, pipeline, campaignFollowUpCount: 1 });
  assert.deepEqual(plan.steps.map(({ id }) => id), [
    "replies", "offers", "holds", "follow-ups", "advance", "settle", "stalled", "targets", "draft", "approvals"
  ]);
  assert.equal(plan.nextStepId, "holds");
  assert.equal(plan.steps.find(({ id }) => id === "offers").count, 0);
  for (const key of keys.slice(1)) {
    const step = plan.steps.find(({ id }) => id === key);
    assert.equal(step.key, key);
    assert.equal(step.count, 7);
    assert.deepEqual(step.items, items.slice(0, 5));
  }
  assert.equal(items.length, 7);
});
