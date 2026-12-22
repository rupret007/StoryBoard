import test from "node:test";
import assert from "node:assert/strict";
import shared from "../dist/index.js";

const { PLAN_TIERS, PLAN_COMPARISON_ROWS, canUseFeature, normalizePlanTier,
  DEFAULT_NEW_BAND_PLAN_TIER, getTierLimits, buildProRequiredPayload } = shared;
const copy = JSON.stringify([PLAN_TIERS, PLAN_COMPARISON_ROWS]);

test("pricing and feature labels never use dashes", () => assert.doesNotMatch(copy, /[-–—]/));
test("public pricing never names private customers", () => assert.doesNotMatch(copy, /stalemate|rad\s*dad|jeff|story/i));

test("every Pro allowance strictly exceeds Free", () => {
  assert.equal(PLAN_TIERS.FREE.monthlyPriceCents, 0);
  assert.equal(PLAN_TIERS.PRO.monthlyPriceCents, 1000);
  for (const [key, free] of Object.entries(getTierLimits("FREE"))) {
    const pro = getTierLimits("PRO")[key];
    if (typeof free === "number") assert.ok(pro > free);
    else {
      assert.ok(Object.isFrozen(free) && Object.isFrozen(pro));
      for (const period of ["daily", "monthly"]) assert.ok(pro[period] > free[period], key);
    }
  }
});

test("all gated capabilities require Pro", () => {
  for (const key of ["auto_within_rules", "auto_booking_email_replies", "auto_social_posts",
    "auto_social_replies", "batch_weekly_plan", "usage_csv_export", "multi_member_roles",
    "settlement_splits", "priority_support", ...PLAN_TIERS.PRO.features]) {
    assert.equal(canUseFeature("FREE", key), false);
    assert.equal(canUseFeature("PRO", key), true);
    assert.equal(buildProRequiredPayload(key).feature, key);
  }
});

test("legacy bands keep Pro and new bands explicitly start Free", () => {
  for (const value of [undefined, null, "pilot", " Pro ", "PRO"]) assert.equal(normalizePlanTier(value), "PRO");
  for (const value of ["free", " FrEe ", "other", {}]) assert.equal(normalizePlanTier(value), "FREE");
  assert.equal(DEFAULT_NEW_BAND_PLAN_TIER, "FREE");
});

test("overrides preserve zero and cannot mutate defaults or enable automation", () => {
  const limits = getTierLimits("FREE", { managerCalls: 8, captionCalls: { daily: 0 },
    autoSocialPosts: 5, entitlementV1: { caps: { totalTokens: { daily: 200, monthly: 500 } } } });
  assert.equal(limits.managerCalls.daily, 8);
  assert.equal(limits.captionCalls.daily, 0);
  assert.equal(limits.autoSocialPosts.daily, 0);
  assert.deepEqual(limits.outputTokens, { daily: 200, monthly: 500 });
  assert.equal(getTierLimits("FREE").managerCalls.daily, 5);
});

test("Pro highlights and comparisons disclose simulated replies and conditional publishing", () => {
  for (const lines of [PLAN_TIERS.PRO.highlights, PLAN_COMPARISON_ROWS.flat()]) {
    const text = lines.join(" ");
    assert.match(text, /simulated booking email and social comment replies/i);
    assert.doesNotMatch(text, /pilot/i);
    assert.match(text, /eligible social posts with live publishing enabled/i);
    assert.doesNotMatch(text, /Auto within rules for booking email replies/);
  }
});

test("the Pro reply cell still says simulated when read alone", () => {
  const row = PLAN_COMPARISON_ROWS.find(([label]) => label.startsWith("Simulated booking"));
  assert.equal(row[2], "Preview simulated replies");
});
