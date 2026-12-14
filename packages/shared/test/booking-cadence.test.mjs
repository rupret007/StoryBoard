import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const now = new Date("2030-03-10T15:00:00Z");
const base = {
  status: "sent", followUpCount: 0, followUpDueAt: new Date("2030-03-10T12:00:00Z"),
  contactEmail: "booker@example.com", optedOut: false, pendingFollowUpApproval: false, unconfirmedFollowUp: false, opportunityStage: "outreach"
};

test("a pitched venue is due for follow-up 1, then 2, then never again", () => {
  assert.deepEqual(shared.followUpDecision(base, now), { due: true, step: 1 });
  assert.deepEqual(shared.followUpDecision({ ...base, status: "drafted" }, now), { due: true, step: 1 });
  assert.deepEqual(shared.followUpDecision({ ...base, followUpCount: 1 }, now), { due: true, step: 2 });
  assert.deepEqual(shared.followUpDecision({ ...base, followUpCount: 2 }, now), { due: false, reason: "sequence_complete" });
});

test("every stop reason blocks the follow-up", () => {
  const reason = (patch) => shared.followUpDecision({ ...base, ...patch }, now).reason;
  assert.equal(reason({ status: "replied" }), "replied");
  assert.equal(reason({ status: "declined" }), "closed_out");
  assert.equal(reason({ status: "booked" }), "closed_out");
  assert.equal(reason({ status: "ready" }), "not_pitched");
  assert.equal(reason({ status: "approval_requested" }), "not_pitched");
  for (const stage of ["conversation", "offer", "hold", "confirmed", "closed"]) {
    assert.equal(reason({ opportunityStage: stage }), "pipeline_moved_on", stage);
  }
  assert.equal(reason({ contactEmail: " " }), "no_email");
  assert.equal(reason({ optedOut: true }), "opted_out");
  assert.equal(reason({ unconfirmedFollowUp: true }), "delivery_unconfirmed");
  assert.equal(reason({ pendingFollowUpApproval: true }), "approval_pending");
  assert.equal(reason({ followUpDueAt: null }), "not_due");
  assert.equal(reason({ followUpDueAt: new Date("2030-03-10T15:00:01Z") }), "not_due");
});

test("the execute-time stop list is the same list minus pending and due-date checks", () => {
  const stop = (patch) => shared.followUpStopReason({ ...base, ...patch });
  assert.equal(stop({}), null);
  assert.equal(stop({ pendingFollowUpApproval: true }), null, "the approval being executed is the pending one");
  assert.equal(stop({ followUpDueAt: null }), null);
  const cases = [
    [{ status: "replied" }, "replied"], [{ status: "declined" }, "closed_out"], [{ status: "booked" }, "closed_out"],
    [{ status: "ready" }, "not_pitched"], [{ opportunityStage: "hold" }, "pipeline_moved_on"],
    [{ followUpCount: 2 }, "sequence_complete"], [{ contactEmail: "" }, "no_email"], [{ optedOut: true }, "opted_out"],
    [{ unconfirmedFollowUp: true }, "delivery_unconfirmed"]
  ];
  for (const [patch, reason] of cases) assert.equal(stop(patch), reason, JSON.stringify(patch));
});

test("cadence is 7 days to the first follow-up and 14 more to the last", () => {
  assert.deepEqual([...shared.BOOKING_FOLLOW_UP_CADENCE_DAYS], [7, 14]);
  assert.equal(shared.BOOKING_MAX_FOLLOW_UPS, 2);
  assert.equal(shared.nextFollowUpDueAt(1, now).toISOString(), "2030-03-24T15:00:00.000Z");
  assert.equal(shared.nextFollowUpDueAt(2, now), null);
});

test("a band cadence of two positive day counts is valid and used for due dates", () => {
  const parse = (value) => shared.bookingFollowUpCadencePatchSchema.safeParse(value);
  assert.deepEqual(parse({ firstDays: 7, secondDays: 14 }).data, { firstDays: 7, secondDays: 14 });
  assert.deepEqual(parse({ firstDays: 1, secondDays: 90 }).data, { firstDays: 1, secondDays: 90 });
  assert.deepEqual(shared.bookingFollowUpCadenceDays({ firstDays: 3, secondDays: 5 }), [3, 5]);
  assert.equal(shared.nextFollowUpDueAt(1, now, [3, 5]).toISOString(), "2030-03-15T15:00:00.000Z");
  assert.equal(shared.nextFollowUpDueAt(2, now, [3, 5]), null);
  assert.equal(shared.followUpDecision({ ...base, followUpCount: 2 }, now).reason, "sequence_complete");
});

test("follow-up labels and summary use the band cadence, not hardcoded 7 and 14", () => {
  assert.equal(shared.followUpCadenceStepLabel(1), "Day-7 follow-up");
  assert.equal(shared.followUpCadenceStepLabel(2), "Last follow-up (day 14)");
  assert.equal(shared.followUpCadenceStepLabel(1, { firstDays: 3, secondDays: 5 }), "Day-3 follow-up");
  assert.equal(shared.followUpCadenceStepLabel(2, { firstDays: 3, secondDays: 5 }), "Last follow-up (day 5)");
  assert.equal(shared.followUpCadenceStepLabel(1, { firstDays: 1, secondDays: 90 }), "Day-1 follow-up");
  assert.match(shared.followUpCadenceSummary(), /7 days after a pitch/);
  assert.match(shared.followUpCadenceSummary(), /14 days later/);
  assert.match(shared.followUpCadenceSummary({ firstDays: 3, secondDays: 5 }), /3 days after a pitch/);
  assert.match(shared.followUpCadenceSummary({ firstDays: 3, secondDays: 5 }), /5 days later/);
  assert.match(shared.followUpCadenceSummary({ firstDays: 1, secondDays: 1 }), /1 day after a pitch/);
  assert.match(shared.followUpCadenceSummary({ firstDays: 1, secondDays: 1 }), /1 day later/);
  assert.equal(shared.followUpCadenceStepLabel(1, { firstDays: 0, secondDays: 14 }), "Day-7 follow-up");
});

test("cadence rejects empty, extra, non-integer, out-of-range, and more than two follow-ups", () => {
  const parse = (value) => shared.bookingFollowUpCadencePatchSchema.safeParse(value);
  for (const value of [
    {}, { firstDays: 7 }, { secondDays: 14 }, { firstDays: 7, secondDays: 14, thirdDays: 21 },
    { firstDays: 0, secondDays: 14 }, { firstDays: 7, secondDays: 0 }, { firstDays: -1, secondDays: 14 },
    { firstDays: 7.5, secondDays: 14 }, { firstDays: "7", secondDays: 14 }, { firstDays: 7, secondDays: 91 },
    { firstDays: 1, secondDays: 14, extra: 1 }
  ]) {
    assert.equal(parse(value).success, false, JSON.stringify(value));
  }
});

test("automatic stage moves only go forward and stop at offer", () => {
  const move = shared.automaticStageFor;
  assert.equal(move("target", "pitch_sent"), "outreach");
  assert.equal(move("outreach", "pitch_sent"), null);
  assert.equal(move("target", "reply_received"), "conversation");
  assert.equal(move("outreach", "reply_received"), "conversation");
  assert.equal(move("conversation", "reply_received"), null);
  assert.equal(move("conversation", "offer_received"), "offer");
  for (const stage of ["offer", "hold", "confirmed", "closed"]) {
    for (const signal of ["pitch_sent", "reply_received", "offer_received"]) {
      assert.equal(move(stage, signal), null, `${stage} + ${signal}`);
    }
  }
  assert.deepEqual(shared.automaticStageSources("offer_received"), ["target", "outreach", "conversation", "nurture"]);
});

test("a later reply parks an early booking in nurture; any later signal moves it on", () => {
  const move = shared.automaticStageFor;
  for (const stage of ["target", "outreach", "conversation"]) assert.equal(move(stage, "later_received"), "nurture", stage);
  for (const stage of ["nurture", "offer", "hold", "confirmed", "closed"]) assert.equal(move(stage, "later_received"), null, stage);
  assert.equal(move("nurture", "pitch_sent"), "outreach");
  assert.equal(move("nurture", "reply_received"), "conversation");
  assert.equal(move("nurture", "offer_received"), "offer");
  assert.equal(move("nurture", "decline_received"), "closed");
});

test("follow-up approval payloads are a pitch or a follow-up, never both", () => {
  const draft = { message: { to: "booker@example.com", subject: "Following up", body: "Hi" } };
  const followUp = { campaignId: "c1", step: 1, deliveryMode: "send_on_execution", recipients: [{ recipientId: "r1" }] };
  assert.equal(shared.outboundEmailBatchPayloadSchema.safeParse({ drafts: [draft], followUp }).success, true);
  assert.equal(shared.outboundEmailBatchPayloadSchema.safeParse({ drafts: [draft, draft], followUp }).success, false);
  assert.equal(shared.outboundEmailBatchPayloadSchema.safeParse({ drafts: [draft], followUp: { ...followUp, step: 3 } }).success, false);
  assert.equal(shared.outboundEmailBatchPayloadSchema.safeParse({
    drafts: [draft], followUp,
    campaign: { campaignId: "c1", recipients: [{ recipientId: "r1", followUpDueAt: "2030-03-10T12:00:00Z" }] }
  }).success, false);
});

test("a do-not-contact venue stops follow-ups, ahead of an opt-out, and only when flagged", () => {
  assert.equal(shared.followUpStopReason(base), null);
  assert.equal(shared.followUpStopReason({ ...base, doNotContact: false }), null);
  assert.equal(shared.followUpStopReason({ ...base, doNotContact: true }), "do_not_contact");
  assert.equal(shared.followUpStopReason({ ...base, doNotContact: true, optedOut: true }), "do_not_contact");
  assert.deepEqual(shared.followUpDecision({ ...base, doNotContact: true }, now), { due: false, reason: "do_not_contact" });
});

test("marking a venue do not contact needs a short reason; clearing needs none", () => {
  const parse = (value) => shared.venueDoNotContactSchema.safeParse(value);
  assert.equal(parse({ doNotContact: true }).success, false);
  assert.equal(parse({ doNotContact: true, reason: "  " }).success, false);
  assert.equal(parse({ doNotContact: true, reason: "x".repeat(301) }).success, false);
  assert.equal(parse({ doNotContact: true, reason: "Example reason", extra: 1 }).success, false);
  assert.deepEqual(parse({ doNotContact: true, reason: " Example reason " }).data, { doNotContact: true, reason: "Example reason" });
  assert.equal(parse({ doNotContact: false }).success, true);
  assert.equal(parse({ doNotContact: false, reason: null }).success, true);
  assert.equal(shared.venueDoNotContactRefusal(["Example Hall"], "Nothing was sent."), "Example Hall is marked do not contact. Nothing was sent.");
  assert.equal(shared.venueDoNotContactRefusal(["Example Room", "Example Hall", "Example Room"], "Nothing was prepared."),
    "Example Hall, Example Room are marked do not contact. Nothing was prepared.");
  assert.equal(shared.venueDoNotContactRefusal([], "Nothing was sent."), "This venue is marked do not contact. Nothing was sent.");
});
