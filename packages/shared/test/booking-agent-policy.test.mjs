import assert from "node:assert/strict";
import test from "node:test";
import policy from "../dist/booking-agent-policy.js";

const { defaultBookingAgentSettings, evaluateOutboundDecision, isBookingOptedOut, isDuplicateFirstPitch, requiresHumanEscalation } = policy;
const settings = { ...defaultBookingAgentSettings, enabled: true, killSwitchEngaged: false, autonomyLevel: "auto_within_limits" };
const target = { venueId: "example-hall", email: "booking@example.com" };
const now = new Date("2030-07-01T14:00:00Z");
const limits = { minFeeMinor: 5000, maxDistanceKm: 100, blackoutDates: ["2030-07-02", "2030-07-04..2030-07-06"] };
const prior = (days) => new Date(now.getTime() - days * 86_400_000);
const followUp = { kind: "follow_up", followUpsSent: 0, lastSentAt: prior(7) };

for (const [name, input, overrides, action, ...reasons] of [
  ["shipped defaults", {}, defaultBookingAgentSettings, "block", "kill_switch"],
  ["disabled with switch released", {}, { enabled: false }, "block", "disabled"],
  ["invalid autonomy", {}, { autonomyLevel: "unknown" }, "block", "invalid_settings"],
  ["invalid timezone", {}, { timeZone: "Invalid/Zone" }, "block", "invalid_settings"],
  ["invalid blackout", {}, { blackoutDates: ["2030-02-30"] }, "block", "invalid_settings"],
  ["reversed blackout", {}, { blackoutDates: ["2030-07-06..2030-07-04"] }, "block", "invalid_settings"],
  ["invalid window", {}, { quietHoursStart: 17 }, "block", "invalid_settings"],
  ["missing follow-up interval", {}, { maxFollowUps: 3 }, "block", "invalid_settings"],
  ["cap hard maximum", {}, { dailySendCap: 51 }, "block", "invalid_settings"],
  ["draft only", {}, { autonomyLevel: "draft_only" }, "draft", "draft_only"],
  ["approve each", {}, { autonomyLevel: "approve_each" }, "request_approval", "approve_each"],
  ["email suppression", { optOuts: [{ kind: "email", value: " Booking@Example.com " }] }, {}, "block", "opt_out"],
  ["domain suppression on follow-up", { ...followUp, optOuts: [{ kind: "domain", value: "example.com" }] }, {}, "block", "opt_out"],
  ["domain suppression of a subdomain on reply", { kind: "reply", target: { ...target, email: "booking@sub.example.com" }, optOuts: [{ kind: "domain", value: "example.com" }] }, {}, "block", "opt_out"],
  ["different domain suffix", { target: { ...target, email: "booking@otherexample.com" }, optOuts: [{ kind: "domain", value: "example.com" }] }, {}, "send"],
  ["duplicate venue", { pitchHistory: [{ ...target, email: "shows@example.com" }] }, {}, "block", "duplicate_first_pitch"],
  ["duplicate email", { pitchHistory: [{ venueId: "example-theater", email: "BOOKING@EXAMPLE.COM" }] }, { autonomyLevel: "draft_only" }, "block", "duplicate_first_pitch"],
  ["missing pitch history", { pitchHistory: undefined }, {}, "block", "missing_pitch_history"],
  ["missing suppression context", { optOuts: undefined }, {}, "block", "invalid_message_context"],
  ["invalid recipient", { target: { ...target, email: "invalid" } }, {}, "block", "invalid_message_context"],
  ["money in a draft", { text: "A $50 guarantee" }, { autonomyLevel: "draft_only" }, "block", "human_escalation_required"],
  ["contracts in approval mode", { text: "We have an agreement" }, { autonomyLevel: "approve_each" }, "request_approval", "human_escalation_required"],
  ["insurance in a reply", { kind: "reply", text: "Please send your COI" }, {}, "request_approval", "human_escalation_required"],
  ["before local open", { now: new Date("2030-07-01T13:59:00Z") }, {}, "request_approval", "quiet_hours"],
  ["at local close", { now: new Date("2030-07-01T22:00:00Z") }, {}, "request_approval", "quiet_hours"],
  ["all-hours window", { now: new Date("2030-07-01T22:00:00Z") }, { quietHoursStart: 0, quietHoursEnd: 24 }, "send"],
  ["winter local opening", { now: new Date("2030-01-01T15:00:00Z") }, {}, "send"],
  ["invalid clock", { now: new Date(NaN) }, {}, "request_approval", "quiet_hours"],
  ["below daily cap at local opening", { sentToday: 9 }, {}, "send"],
  ["daily cap reached", { sentToday: 10 }, {}, "request_approval", "daily_cap"],
  ["missing daily count", { sentToday: undefined }, {}, "request_approval", "daily_cap"],
  ["zero cap", {}, { dailySendCap: 0 }, "request_approval", "daily_cap"],
  ["blackout day", { proposal: { date: "2030-07-02" } }, limits, "request_approval", "blackout_date"],
  ["inclusive blackout range", { proposal: { date: "2030-07-06" } }, limits, "request_approval", "blackout_date"],
  ["valid proposal at boundaries", { proposal: { date: "2030-07-07", feeMinor: 5000, distanceKm: 100 } }, limits, "send"],
  ["optional proposal absent", {}, limits, "send"],
  ["all proposal limits fail", { proposal: { date: "invalid", feeMinor: 4999, distanceKm: 101 } }, limits, "request_approval", "blackout_date", "minimum_fee", "maximum_distance"],
  ["first follow-up at day seven", followUp, {}, "send"],
  ["second follow-up too early", { ...followUp, followUpsSent: 1, lastSentAt: prior(13) }, {}, "request_approval", "follow_up_spacing"],
  ["second follow-up at day fourteen", { ...followUp, followUpsSent: 1, lastSentAt: prior(14) }, {}, "send"],
  ["follow-up cap reached", { ...followUp, followUpsSent: 2 }, {}, "request_approval", "follow_up_cap"],
  ["missing follow-up history", { ...followUp, lastSentAt: undefined }, {}, "request_approval", "follow_up_spacing"],
  ["unknown message kind", { kind: "unknown" }, {}, "block", "invalid_message_context"]
]) {
  test(name, () => assert.deepEqual(evaluateOutboundDecision({
    target, now, text: "Test Band would love to play Example Hall.", sentToday: 0, optOuts: [],
    kind: "first_pitch", pitchHistory: [], ...input, settings: { ...settings, ...overrides }
  }), { action, reasons }));
}

test("escalation catches financial and contractual language", () => {
  for (const text of ["What is your fee?", "50% deposit", "Signed contract", "Tech rider", "Fully insured",
    "An exclusive date", "Legal terms", "Hold harmless", "Door split", "500 USD", "＄500", "2.5k", "Reimbursement", "Payment", "Cancellation"]) {
    assert.equal(requiresHumanEscalation(text), true, text);
  }
  assert.equal(requiresHumanEscalation("Would Test Band play Example Hall on Friday?"), false);
  assert.equal(requiresHumanEscalation("We are not booking right now, take us off the list for Friday"), false);
  assert.equal(requiresHumanEscalation("Who is paying the sound guy tonight?"), false);
  assert.equal(requiresHumanEscalation("They are paying us $500."), true);
  const started = Date.now();
  assert.equal(requiresHumanEscalation("a".repeat(50_000)), true);
  assert.ok(Date.now() - started < 50, "a long note returns before the money pattern runs");
});

test("plus-addressed aliases of an opted-out mailbox are suppressed", () => {
  const canonical = [{ kind: "email", value: "booking@example.com" }];
  const tagged = [{ kind: "email", value: "Booking+Shows@Example.com" }];
  assert.equal(isBookingOptedOut("booking+shows@example.com", canonical), true);
  assert.equal(isBookingOptedOut("BOOKING+RAD-DAD@example.com", canonical), true);
  assert.equal(isBookingOptedOut("booking@example.com", tagged), true);
  assert.equal(isBookingOptedOut("booking+stalemate@example.com", tagged), true);
  assert.equal(isBookingOptedOut("bookings@example.com", canonical), false, "a different local part is a different mailbox");
  assert.equal(isBookingOptedOut("booking@otherexample.com", canonical), false);
  assert.equal(isBookingOptedOut("Booker@Example.com.", [{ kind: "email", value: "booker@example.com" }]), true);
  assert.equal(isBookingOptedOut("booker@example.com", [{ kind: "email", value: "Booker@Example.com." }]), true);
  assert.equal(isBookingOptedOut("booker.name@example.com", [{ kind: "email", value: "booker.name@example.com" }]), true);
  assert.equal(isBookingOptedOut("booker.name@example.com.", [{ kind: "email", value: "booker.name@example.com" }]), true);
  assert.equal(isBookingOptedOut("booker@example.com", [{ kind: "email", value: "booker.name@example.com." }]), false);
  assert.equal(isBookingOptedOut("j.e.f.f+rad@googlemail.com", [{ kind: "email", value: "jeff@gmail.com" }]), true);
  assert.equal(evaluateOutboundDecision({
    target: { ...target, email: "booking+shows@example.com" }, now, text: "Test Band would love to play Example Hall.",
    sentToday: 0, optOuts: canonical, kind: "first_pitch", pitchHistory: [], settings
  }).action, "block");
});

test("plus-addressed aliases of an already-pitched mailbox are duplicate first pitches", () => {
  assert.equal(isDuplicateFirstPitch(
    { venueId: "example-theater", email: "booking+shows@example.com" },
    [{ venueId: "example-hall", email: "Booking@Example.com" }]
  ), true);
  assert.equal(isDuplicateFirstPitch(
    { venueId: "example-theater", email: "bookings@example.com" },
    [{ venueId: "example-hall", email: "booking@example.com" }]
  ), false);
  assert.equal(isDuplicateFirstPitch(
    { venueId: "example-theater", email: "j.e.f.f+rad@googlemail.com" },
    [{ venueId: "example-hall", email: "jeff@gmail.com" }]
  ), true);
});
