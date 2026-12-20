import assert from "node:assert/strict";
import test from "node:test";
import shared from "../dist/index.js";

const {
  evaluateAutomationDecision, defaultBandAutomationSettings: defaults, isInAutomationQuietHours,
  bandAutomationSettingsPatchSchema, socialReplyAutomationFlags, diffAutomationSettings, automationLevelCopy
} = shared;

// 2030-06-05 18:00 UTC is 13:00 in Chicago, outside the default 22..8 quiet window.
const noon = new Date("2030-06-05T18:00:00Z");
// 2030-06-06 05:00 UTC is 00:00 in Chicago, inside the quiet window.
const midnight = new Date("2030-06-06T05:00:00Z");
const auto = {
  ...defaults,
  bookingEmailRepliesLevel: "AUTO_WITHIN_RULES",
  socialPostsLevel: "AUTO_WITHIN_RULES",
  socialRepliesLevel: "AUTO_WITHIN_RULES"
};
const channels = ["booking_email_replies", "social_posts", "social_replies"];
const decide = (settings, channel, extra = {}) =>
  evaluateAutomationDecision({ settings, channel, todayAutoCount: 0, confidenceScore: 100, riskLevel: "low", now: noon, ...extra });

test("every channel defaults to Approve first and never auto-executes", () => {
  assert.equal(defaults.bookingEmailRepliesLevel, "APPROVE_FIRST");
  assert.equal(defaults.socialPostsLevel, "APPROVE_FIRST");
  assert.equal(defaults.socialRepliesLevel, "APPROVE_FIRST");
  assert.equal(defaults.pausedAll, false);
  assert.deepEqual([defaults.bookingEmailDailyCap, defaults.socialPostsDailyCap, defaults.socialRepliesDailyCap], [10, 5, 15]);
  for (const channel of channels) {
    assert.deepEqual(decide(defaults, channel), { decision: "require_approval", reason: "approve_first" });
  }
});

test("Draft only drafts, even while paused", () => {
  const draft = { ...defaults, socialPostsLevel: "DRAFT_ONLY" };
  assert.deepEqual(decide(draft, "social_posts"), { decision: "draft_only", reason: "draft_only" });
  assert.deepEqual(decide({ ...draft, pausedAll: true }, "social_posts"), { decision: "draft_only", reason: "draft_only" });
});

test("Auto within rules runs routine items inside the cap", () => {
  for (const channel of channels) {
    assert.deepEqual(decide(auto, channel), { decision: "auto_execute", reason: "within_rules" });
  }
});

test("Pause all holds every auto channel for a person", () => {
  for (const channel of channels) {
    assert.deepEqual(decide({ ...auto, pausedAll: true }, channel), { decision: "require_approval", reason: "automation_paused" });
  }
});

test("hard holds always win over Auto within rules", () => {
  const hold = (flags) => decide(auto, "booking_email_replies", { flags }).reason;
  assert.equal(hold({ isOptedOut: true }), "opted_out");
  assert.equal(hold({ isOptedOut: true, isFinancialOrContractual: true }), "opted_out");
  assert.equal(hold({ isFinancialOrContractual: true }), "escalation_hold");
  assert.equal(hold({ isEscalated: true }), "escalation_hold");
  assert.equal(hold({ isDisputeOrNegativeSentiment: true }), "escalation_hold");
  assert.equal(hold({ isUnclearIntent: true }), "escalation_hold");
  assert.equal(hold({ isSpam: true }), "escalation_hold");
  for (const flags of [{ isOptedOut: true }, { isFinancialOrContractual: true }, { isSpam: true }]) {
    assert.equal(decide(auto, "social_replies", { flags }).decision, "require_approval");
  }
});

test("daily caps hold once used up, and bad counts hold", () => {
  assert.equal(decide(auto, "social_posts", { todayAutoCount: 4 }).decision, "auto_execute");
  assert.deepEqual(decide(auto, "social_posts", { todayAutoCount: 5 }), { decision: "require_approval", reason: "daily_cap_reached" });
  assert.equal(decide(auto, "booking_email_replies", { todayAutoCount: 10 }).reason, "daily_cap_reached");
  assert.equal(decide(auto, "social_replies", { todayAutoCount: 14 }).decision, "auto_execute");
  assert.equal(decide(auto, "social_replies", { todayAutoCount: 15 }).reason, "daily_cap_reached");
  assert.equal(decide(auto, "social_replies", { todayAutoCount: -1 }).reason, "daily_cap_reached");
  assert.equal(decide(auto, "social_replies", { todayAutoCount: Number.NaN }).reason, "daily_cap_reached");
});

test("quiet hours wrap midnight and hold auto runs unless turned off", () => {
  assert.equal(isInAutomationQuietHours(defaults, noon), false);
  assert.equal(isInAutomationQuietHours(defaults, midnight), true);
  assert.equal(isInAutomationQuietHours({ ...defaults, quietHoursStart: 9, quietHoursEnd: 17 }, noon), true);
  assert.equal(isInAutomationQuietHours({ ...defaults, quietHoursStart: 8, quietHoursEnd: 8 }, midnight), false);
  assert.deepEqual(decide(auto, "social_posts", { now: midnight }), { decision: "require_approval", reason: "quiet_hours" });
  assert.equal(decide(auto, "social_posts", { now: midnight, flags: { enforceQuietHours: false } }).decision, "auto_execute");
  assert.equal(decide(auto, "social_posts", { now: new Date("bad") }).reason, "quiet_hours");
});

test("unreadable settings or channels hold for a person", () => {
  assert.equal(decide({ ...auto, socialPostsLevel: "YOLO" }, "social_posts").reason, "invalid_settings");
  assert.equal(decide({ ...auto, socialPostsDailyCap: 0 }, "social_posts").reason, "invalid_settings");
  assert.equal(decide(auto, "fan_email").reason, "invalid_settings");
  assert.equal(decide(null, "social_posts").decision, "require_approval");
});

test("patch schema validates caps, levels, hours, and zone", () => {
  const ok = (value) => bandAutomationSettingsPatchSchema.safeParse(value).success;
  assert.ok(ok({ socialPostsDailyCap: 1 }));
  assert.ok(ok({ socialPostsDailyCap: 100, bookingEmailRepliesLevel: "AUTO_WITHIN_RULES", pausedAll: true }));
  assert.ok(!ok({ socialPostsDailyCap: 0 }));
  assert.ok(!ok({ socialPostsDailyCap: 101 }));
  assert.ok(!ok({ socialPostsDailyCap: 2.5 }));
  assert.ok(!ok({ socialRepliesLevel: "auto" }));
  assert.ok(!ok({ quietHoursStart: 24 }));
  assert.ok(!ok({ timeZone: "Mars/Olympus" }));
  assert.ok(!ok({ artistId: "other-band" }));
});

test("social reply flags hold spam, trolls, opt-outs, money, and unclear asks", () => {
  const flags = (triage, body, extra = {}) => socialReplyAutomationFlags({ triage, body, willReply: true, needsJeff: false, ...extra });
  const routine = flags("thanks", "Great show last night!");
  assert.equal(decide(auto, "social_replies", { flags: routine }).decision, "auto_execute");
  assert.equal(flags("spam", "Buy followers").isSpam, true);
  assert.equal(flags("troll", "You suck").isDisputeOrNegativeSentiment, true);
  assert.equal(flags("thanks", "Worst show ever, I want a refund").isDisputeOrNegativeSentiment, true);
  assert.equal(flags("question", "Please stop messaging me").isOptedOut, true);
  assert.equal(flags("booking", "Can you play our bar?").isFinancialOrContractual, true);
  assert.equal(flags("question", "What is your fee?").isFinancialOrContractual, true);
  assert.equal(flags("unknown", "hmm").isUnclearIntent, true);
  assert.equal(flags("question", "When is the next show?", { needsJeff: true }).isEscalated, true);
});

test("diff lists only changed keys and labels stay plain", () => {
  assert.deepEqual(diffAutomationSettings(defaults, { ...defaults, socialPostsDailyCap: 7 }),
    { socialPostsDailyCap: { before: 5, after: 7 } });
  assert.deepEqual(Object.values(automationLevelCopy).map(({ label }) => label), ["Draft only", "Approve first", "Auto within rules"]);
});

test("risk scoring checks inbound and outbound text and holds at any confidence for high risk", () => {
  const score = (text, metadata) => shared.scoreAutomationCandidate({ channel: "booking_email_replies", text, metadata });
  const text = "Thanks for checking our availability!";
  assert.equal(score(text).confidenceScore, 70);
  assert.equal(score(text, { hasVenue: true }).confidenceScore, 85);
  assert.equal(score(text, { hasVenue: true, hasDate: true }).confidenceScore, 100);
  for (const cue of ["deposit", "rider", "legal", "$400", "guarantee", "contract", "angry", "dispute", "phishing", "unsubscribe", "opt out"]) {
    const result = score(text, { inboundText: cue });
    assert.equal(result.riskLevel, "high", cue);
    assert.ok(result.suggestedEscalation);
    assert.equal(decide(auto, channels[0], { ...result, confidenceScore: 100 }).reason, "low_confidence");
  }
  for (const draft of ["", "ok", "Maybe next weekend", "????????????"]) assert.equal(score(draft).riskLevel, "high");
  for (const value of [59, 96, 80.5]) assert.ok(!bandAutomationSettingsPatchSchema.safeParse({ minConfidenceScore: value }).success);
  for (const value of [60, 95]) assert.ok(bandAutomationSettingsPatchSchema.safeParse({ minConfidenceScore: value }).success);
});

test("follow-ups honor spacing, final allowed touch, pause signals and invalid inputs", () => {
  const cadence = extra => shared.evaluateFollowUpCadence({ daysSinceLastTouch: 3, followUpNumber: 2, maxFollowUps: 2,
    followUpDays: 3, hasReply: false, isOptedOut: false, hasBounce: false, inQuietHours: false, ...extra });
  assert.equal(cadence({}), "due");
  assert.equal(cadence({ followUpDays: [3, 7] }), "too_soon");
  assert.equal(cadence({ followUpDays: [3, 7], daysSinceLastTouch: 7 }), "due");
  assert.equal(cadence({ followUpDays: [3] }), "invalid");
  for (const [input, reason] of [
    [{ hasReply: true }, "replied"], [{ hasBounce: true }, "bounced"], [{ isOptedOut: true, hasReply: true }, "opted_out"],
    [{ inQuietHours: true }, "quiet_hours"], [{ daysSinceLastTouch: 2.99 }, "too_soon"], [{ maxFollowUps: 0 }, "limit_reached"],
    [{ followUpNumber: 3 }, "limit_reached"], [{ followUpNumber: 0 }, "invalid"], [{ daysSinceLastTouch: NaN }, "invalid"],
    [{ followUpDays: -1 }, "invalid"], [{ maxFollowUps: 2.5 }, "invalid"]
  ]) assert.equal(cadence(input), reason);
});

test("show readiness selects one unsent window, only listing missing tasks", () => {
  const preview = (hoursUntilShow, extra) => shared.evaluateShowDayReadinessReminders({
    hoursUntilShow, advancePacketReady: false, setlistConfirmed: false, loadInConfirmed: false, sentMilestones: [], ...extra
  });
  for (const hours of [169, 0, -1, NaN, Infinity]) assert.deepEqual(preview(hours), []);
  for (const [hours, milestone] of [[168, 168], [24.1, 168], [24, 24], [4.1, 24], [4, 4], [0.1, 4]]) {
    assert.deepEqual(preview(hours), [{ milestone, checklist: ["advance_packet", "setlist", "load_in"] }]);
    assert.deepEqual(preview(hours, { sentMilestones: [milestone] }), []);
  }
  assert.deepEqual(preview(4, { sentMilestones: [168, 24], setlistConfirmed: true, advancePacketReady: true }), [{ milestone: 4, checklist: ["load_in"] }]);
  assert.deepEqual(preview(4, { setlistConfirmed: true, advancePacketReady: true, loadInConfirmed: true }), []);
});
