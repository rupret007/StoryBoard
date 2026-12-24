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
  for (const text of ["Thanks, but don’t contact me", "Thanks, do not  email me", "Don’t message me"]) {
    assert.equal(flags("thanks", text).isOptedOut, true, text);
  }
  for (const mark of ["‘", "’", "ʼ", "´", "′", "\x60", "'"]) {
    const body = `Thanks, don${mark}t  contact me`;
    assert.equal(flags("thanks", body).isOptedOut, true, body);
    const score = shared.scoreAutomationCandidate({
      channel: "social_replies", text: "Thanks for being there.", metadata: { inboundText: body }
    });
    assert.ok(score.riskReasons.includes("opt_out"), body);
  }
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

test("settings diffs read as plain English, never raw camelCase keys", () => {
  const { formatAutomationChangesSummary, formatAutomationSettingLabel } = shared;
  const summary = formatAutomationChangesSummary(diffAutomationSettings(defaults, {
    ...defaults, socialPostsLevel: "AUTO_WITHIN_RULES", socialPostsDailyCap: 3, quietHoursStart: 23, minConfidenceScore: 90
  }));
  assert.match(summary, /Social posts level from Approve first to Auto within rules/);
  assert.match(summary, /Social posts daily cap from 5 to 3/);
  assert.match(summary, /Quiet hours start from 10 PM to 11 PM/);
  assert.match(summary, /Minimum confidence score from 85\/100 to 90\/100/);
  assert.doesNotMatch(summary, /[a-z][A-Z]|_[A-Z]|AUTO_WITHIN_RULES|APPROVE_FIRST/);
  for (const key of Object.keys(defaults)) assert.doesNotMatch(formatAutomationSettingLabel(key), /[a-z][A-Z]/, key);
  assert.equal(formatAutomationSettingLabel("someNewField"), "Some new field");
  assert.equal(formatAutomationChangesSummary({}), "No settings changed.");
});

test("risk reasons read as plain English, never raw snake_case", () => {
  const { formatAutomationRiskReason, scoreAutomationCandidate } = shared;
  assert.equal(formatAutomationRiskReason("financial_or_contractual"), "Mentions money or a contract");
  assert.equal(formatAutomationRiskReason("brand_new_code"), "Brand new code");
  const { riskReasons } = scoreAutomationCandidate({ channel: "booking_email_replies", text: "$500 maybe?? unsubscribe scam verify your account" });
  assert.ok(riskReasons.length >= 4);
  for (const reason of [...riskReasons, "limited_context", "missing_venue", "missing_date"]) {
    assert.doesNotMatch(formatAutomationRiskReason(reason), /_/, reason);
  }
});

test("channel state follows the evaluator: draft, paused, approve, cap, quiet, auto", () => {
  const { describeAutomationChannelState: describe, describeAutomationState } = shared;
  const at = (settings, extra = {}) => describe({ settings, channel: "social_posts", todayAutoCount: 0, inQuietHours: false, ...extra });
  assert.equal(at(defaults).state, "approve_first");
  assert.equal(at(defaults).autoSending, false);
  assert.equal(at({ ...auto, socialPostsLevel: "DRAFT_ONLY", pausedAll: true }).state, "draft_only");
  assert.equal(at({ ...auto, pausedAll: true }, { todayAutoCount: 99, inQuietHours: true }).state, "paused");
  assert.equal(at({ ...defaults, pausedAll: true }).state, "paused");
  const capped = at(auto, { todayAutoCount: 5, inQuietHours: true });
  assert.deepEqual([capped.state, capped.label, capped.remaining, capped.autoSending], ["cap_reached", "Cap reached", 0, false]);
  assert.match(capped.explanation, /Daily cap reached\. New items today wait for a person to review\./);
  assert.doesNotMatch(capped.explanation, /Holding in Approvals/, "never promises held items land in Approvals");
  assert.equal(at(auto, { todayAutoCount: 2, inQuietHours: true }).state, "quiet_hours");
  const live = at(auto, { todayAutoCount: 2 });
  assert.deepEqual([live.state, live.label, live.used, live.cap, live.remaining, live.autoSending], ["auto_active", "Auto within rules", 2, 5, 3, true]);
  assert.equal(at(auto, { todayAutoCount: -1 }).used, 0, "bad counts never go negative");
  for (const s of [at(defaults), capped, live]) assert.doesNotMatch(s.explanation + s.label, /[–—]/);

  const today = { booking_email_replies: 0, social_posts: 0, social_replies: 0 };
  assert.equal(describeAutomationState({ settings: defaults, today, inQuietHours: false }).top, "human_only");
  const one = describeAutomationState({ settings: { ...defaults, socialRepliesLevel: "AUTO_WITHIN_RULES" }, today: { ...today, social_replies: 4 }, inQuietHours: false });
  assert.deepEqual([one.top, one.autoChannels, one.anyAutoSending, one.usedToday], ["auto_active", 1, false, 4]);
  const paused = describeAutomationState({ settings: { ...auto, pausedAll: true }, today, inQuietHours: false });
  assert.deepEqual([paused.top, paused.anyAutoSending], ["paused", false]);
});

test("decision reasons are validated before they reach a receipt", () => {
  const { isAutomationDecisionReason, automationDecisionReasons } = shared;
  assert.ok(automationDecisionReasons.includes("daily_cap_reached"));
  assert.equal(isAutomationDecisionReason("quiet_hours"), true);
  for (const bad of ["rule_owner_missing", "toString", "__proto__", 3, null]) assert.equal(isAutomationDecisionReason(bad), false);
});

test("top banner copy separates paused, human only, and Auto channels held by caps or quiet hours", () => {
  const { automationTopBannerCopy, describeAutomationState, defaultBandAutomationSettings } = shared;
  const today = { booking_email_replies: 0, social_posts: 0, social_replies: 0 };
  const all = { ...defaultBandAutomationSettings, bookingEmailRepliesLevel: "AUTO_WITHIN_RULES", socialPostsLevel: "AUTO_WITHIN_RULES", socialRepliesLevel: "AUTO_WITHIN_RULES" };
  const live = automationTopBannerCopy(describeAutomationState({ settings: all, today, inQuietHours: false }));
  assert.equal(live.title, "Auto active on 3 of 3 channels");
  assert.match(live.detail, /replies are simulated/i);
  assert.match(live.detail, /connected account with live publishing enabled/);
  const quiet = automationTopBannerCopy(describeAutomationState({ settings: all, today, inQuietHours: true }));
  assert.equal(quiet.title, "Auto set on 3 of 3 channels, none sending right now", "never says Auto active when nothing can send");
  assert.match(quiet.detail, /Every Auto channel is held by the daily cap or quiet hours/);
  const capped = automationTopBannerCopy(describeAutomationState({ settings: all, today: { ...today, social_posts: 5 }, inQuietHours: false }));
  assert.match(capped.detail, /^2 of 3 Auto channels are within their limits/);
  assert.equal(automationTopBannerCopy(describeAutomationState({ settings: { ...all, pausedAll: true }, today, inQuietHours: false })).title, "Channel automation paused");
  assert.equal(automationTopBannerCopy(describeAutomationState({ settings: defaultBandAutomationSettings, today, inQuietHours: false })).title, "Human approval on all channels");
  for (const copy of [live, quiet, capped]) assert.doesNotMatch(copy.title + copy.detail, /[\u2013\u2014]/);
});

test("an invalid usage count fails closed like the evaluator", () => {
  const { describeAutomationChannelState, defaultBandAutomationSettings } = shared;
  const auto = { ...defaultBandAutomationSettings, socialPostsLevel: "AUTO_WITHIN_RULES" };
  for (const bad of [-1, Number.NaN, 1.5]) {
    const s = describeAutomationChannelState({ settings: auto, channel: "social_posts", todayAutoCount: bad, inQuietHours: false });
    assert.deepEqual([s.state, s.autoSending, s.remaining], ["cap_reached", false, 0]);
  }
});

test("all reply settings disclose simulation and social posts require live publishing", () => {
  const today = { booking_email_replies: 0, social_posts: 0, social_replies: 0 };
  for (const level of shared.automationLevels) {
    const settings = { ...defaults, bookingEmailRepliesLevel: level, socialRepliesLevel: level, socialPostsLevel: level };
    for (const input of [{}, { pausedAll: true }, { inQuietHours: true }, { count: 101 }]) {
      const state = shared.describeAutomationState({
        settings: { ...settings, pausedAll: !!input.pausedAll },
        today: input.count ? { booking_email_replies: input.count, social_posts: input.count, social_replies: input.count } : today,
        inQuietHours: !!input.inQuietHours
      });
      for (const row of state.channels) {
        assert.doesNotMatch(row.explanation, /until you tap send|^Sends on its own/i);
        if (row.channel === "social_posts") {
          if (row.state === "auto_active") assert.match(row.explanation, /connected account.*live publishing/i);
        } else {
          assert.match(row.explanation, /simulated/i);
          assert.equal(row.autoSending, false);
        }
      }
      assert.doesNotMatch(shared.automationTopBannerCopy(state).detail, /send on their own/i);
    }
  }
});
