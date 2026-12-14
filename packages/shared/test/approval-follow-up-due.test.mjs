import test from "node:test";
import assert from "node:assert/strict";
import {
  CAMPAIGN_OUTBOUND_ACTION_TYPES,
  OUTBOUND_PAYLOAD_INVALID_PREFIX,
  campaignFollowUpDueAtSchema,
  campaignFollowUpRepairNeeded,
  campaignFollowUpUnresolvedMessage,
  defaultCampaignFollowUpDueAt,
  followUpDueAtIsMalformed,
  isCampaignOutboundActionType,
  operatorApiErrorMessage,
  outboundEmailBatchPayloadSchema,
  outboundPayloadInvalidMessage,
  outboundPayloadIssueSummary,
  repairCampaignFollowUpDueAt,
  SAVED_PITCH_REPAIR_STEP,
  savedPitchRefusalReason,
  savedPitchRefusalText
} from "../dist/index.js";

const now = new Date("2026-12-14T15:00:00.000Z");
const drafts = [
  { message: { to: "booker@example.test", subject: "Booking", body: "Hello" } },
  { message: { to: "talent@example.test", subject: "Booking", body: "Hi" } }
];
const lookup = (recipients, defaultFollowUpDays = 7, campaignId = "campaign-1") =>
  ({ campaignId, defaultFollowUpDays, recipients: new Map(Object.entries(recipients)) });

test("default follow-up date: the recipient's own date wins, else now + campaign days", () => {
  assert.deepEqual(defaultCampaignFollowUpDueAt({ recipientFollowUpDueAt: new Date("2026-12-20T12:00:00.000Z"), defaultFollowUpDays: 7, now }),
    { followUpDueAt: new Date("2026-12-20T12:00:00.000Z"), source: "recipient" });
  assert.deepEqual(defaultCampaignFollowUpDueAt({ recipientFollowUpDueAt: null, defaultFollowUpDays: 7, now }),
    { followUpDueAt: new Date("2026-12-21T15:00:00.000Z"), source: "campaign_default" });
  assert.equal(defaultCampaignFollowUpDueAt({ recipientFollowUpDueAt: "not a date", defaultFollowUpDays: 3, now }).followUpDueAt.toISOString(),
    "2026-12-17T15:00:00.000Z");
  assert.equal(defaultCampaignFollowUpDueAt({ defaultFollowUpDays: 0, now }).followUpDueAt.toISOString(), now.toISOString());
  assert.equal(defaultCampaignFollowUpDueAt({ defaultFollowUpDays: -2, now }).followUpDueAt.toISOString(), "2026-12-21T15:00:00.000Z",
    "an unusable day count falls back to the schema default of 7");
});

test("only the two outbound action types are campaign pitch approvals", () => {
  assert.deepEqual([...CAMPAIGN_OUTBOUND_ACTION_TYPES], ["outbound_email_batch", "outbound_email_send_batch"]);
  assert.equal(isCampaignOutboundActionType("outbound_email_send_batch"), true);
  assert.equal(isCampaignOutboundActionType("booking_agent_reply_review"), false);
  assert.equal(isCampaignOutboundActionType(undefined), false);
});

test("repair fills only missing follow-up dates and leaves drafts and valid dates alone", () => {
  const payload = {
    drafts,
    bookingAgentCompliance: true,
    campaign: {
      campaignId: "campaign-1", deliveryMode: "send_on_execution",
      recipients: [{ recipientId: "r1" }, { recipientId: "r2", followUpDueAt: "2026-12-30T00:00:00.000Z" }]
    }
  };
  const before = structuredClone(payload);
  assert.deepEqual(campaignFollowUpRepairNeeded(payload), { campaignId: "campaign-1", recipientIds: ["r1"] });
  const result = repairCampaignFollowUpDueAt(payload, lookup({ r1: null, r2: new Date("2027-01-05T00:00:00.000Z") }), now);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.changes, [{ index: 0, recipientId: "r1", followUpDueAt: "2026-12-21T15:00:00.000Z", source: "campaign_default" }]);
  assert.deepEqual(result.payload.campaign.recipients, [
    { recipientId: "r1", followUpDueAt: "2026-12-21T15:00:00.000Z" },
    { recipientId: "r2", followUpDueAt: "2026-12-30T00:00:00.000Z" }
  ], "the existing valid date is kept even though the recipient row now says something else");
  assert.equal(result.payload.drafts, payload.drafts, "drafts are the same reference, untouched");
  assert.equal(result.payload.bookingAgentCompliance, true);
  assert.equal(result.payload.campaign.deliveryMode, "send_on_execution");
  assert.deepEqual(payload, before, "the input is not mutated");
  assert.equal(outboundEmailBatchPayloadSchema.safeParse(result.payload).success, true);
});

test("repair uses the recipient's stored follow-up date when it has one", () => {
  const payload = { drafts: drafts.slice(0, 1), campaign: { campaignId: "campaign-1", recipients: [{ recipientId: "r1", followUpDueAt: null }] } };
  const result = repairCampaignFollowUpDueAt(payload, lookup({ r1: "2026-12-18T17:00:00.000Z" }), now);
  assert.deepEqual(result.changes, [{ index: 0, recipientId: "r1", followUpDueAt: "2026-12-18T17:00:00.000Z", source: "recipient" }]);
});

test("repair is idempotent: a second pass changes nothing and returns the same payload", () => {
  const payload = { drafts: drafts.slice(0, 1), campaign: { campaignId: "campaign-1", recipients: [{ recipientId: "r1", followUpDueAt: "" }] } };
  const first = repairCampaignFollowUpDueAt(payload, lookup({ r1: null }), now);
  assert.equal(first.changes.length, 1);
  const second = repairCampaignFollowUpDueAt(first.payload, lookup({ r1: null }), new Date("2027-03-01T00:00:00.000Z"));
  assert.deepEqual(second.changes, []);
  assert.deepEqual(second.problems, []);
  assert.equal(second.payload, first.payload);
});

test("follow-up approvals and payloads without a campaign block are never touched", () => {
  const followUp = {
    drafts: drafts.slice(0, 1),
    followUp: { campaignId: "campaign-1", step: 1, deliveryMode: "draft_only", recipients: [{ recipientId: "r1" }] }
  };
  assert.equal(campaignFollowUpRepairNeeded(followUp), null);
  const result = repairCampaignFollowUpDueAt(followUp, null, now);
  assert.equal(result.payload, followUp);
  assert.deepEqual(result, { payload: followUp, changes: [], problems: [] });
  for (const payload of [null, "text", [], { drafts }, { drafts, campaign: "x" }, { drafts, campaign: { campaignId: "c" } }]) {
    assert.equal(campaignFollowUpRepairNeeded(payload), null);
    assert.deepEqual(repairCampaignFollowUpDueAt(payload, null, now).changes, []);
  }
});

test("a present follow-up date is malformed only when it is not an offset datetime", () => {
  assert.equal(campaignFollowUpDueAtSchema.safeParse("2026-12-24T12:00:00.000Z").success, true);
  assert.equal(followUpDueAtIsMalformed(undefined), false);
  assert.equal(followUpDueAtIsMalformed(null), false);
  assert.equal(followUpDueAtIsMalformed(""), false);
  assert.equal(followUpDueAtIsMalformed("   "), false);
  assert.equal(followUpDueAtIsMalformed("soon"), true);
  assert.equal(followUpDueAtIsMalformed("2026-12-24"), true);
  assert.equal(followUpDueAtIsMalformed("2026-12-24T12:00:00"), true);
  assert.equal(followUpDueAtIsMalformed("2026-12-24T12:00:00.000Z"), false);
});

test("a malformed but present date is not overwritten", () => {
  const payload = { drafts: drafts.slice(0, 1), campaign: { campaignId: "campaign-1", recipients: [{ recipientId: "r1", followUpDueAt: "soon" }] } };
  assert.equal(campaignFollowUpRepairNeeded(payload), null);
  assert.equal(repairCampaignFollowUpDueAt(payload, lookup({ r1: null }), now).payload, payload);
});

test("unresolved campaigns or recipients change nothing and say why", () => {
  const payload = { drafts, campaign: { campaignId: "campaign-1", recipients: [{ recipientId: "r1" }, { recipientId: "r9" }] } };
  assert.deepEqual(repairCampaignFollowUpDueAt(payload, null, now), { payload, changes: [], problems: [{ code: "campaign_not_found" }] });
  assert.deepEqual(repairCampaignFollowUpDueAt(payload, lookup({ r1: null }, 7, "campaign-2"), now).problems, [{ code: "campaign_not_found" }]);
  const partial = repairCampaignFollowUpDueAt(payload, lookup({ r1: null }), now);
  assert.equal(partial.payload, payload, "all-or-nothing: r1 is not filled when r9 cannot be");
  assert.deepEqual(partial.changes, []);
  assert.deepEqual(partial.problems, [{ code: "recipient_not_in_campaign", index: 1, recipientId: "r9" }]);
  const noCampaignId = { drafts, campaign: { recipients: [{ recipientId: "r1" }] } };
  assert.deepEqual(repairCampaignFollowUpDueAt(noCampaignId, lookup({ r1: null }), now).problems, [{ code: "campaign_id_missing" }]);
  const noRecipientId = { drafts, campaign: { campaignId: "campaign-1", recipients: [{}] } };
  assert.deepEqual(repairCampaignFollowUpDueAt(noRecipientId, lookup({ r1: null }), now).problems, [{ code: "recipient_id_missing", index: 0 }]);
});

test("schema failures become one plain sentence that ends with Nothing was sent", () => {
  const issuesFor = (payload) => outboundEmailBatchPayloadSchema.safeParse(payload).error.issues;
  const missing = issuesFor({ drafts: drafts.slice(0, 1), campaign: { campaignId: "c", recipients: [{ recipientId: "r1" }] } });
  const message = outboundPayloadInvalidMessage(missing);
  assert.equal(message, "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing. Nothing was sent.");
  assert.ok(message.startsWith(OUTBOUND_PAYLOAD_INVALID_PREFIX));
  assert.match(outboundPayloadInvalidMessage(issuesFor({ drafts: drafts.slice(0, 1), campaign: { campaignId: "c", recipients: [{ recipientId: "r1", followUpDueAt: "soon" }] } })),
    /the follow-up date for a recipient is not a valid date\. Nothing was sent\.$/);
  assert.match(outboundPayloadInvalidMessage(issuesFor({ drafts: [{ message: { to: "", subject: "s", body: "b" } }] })), /an email address is missing\./);
  assert.match(outboundPayloadInvalidMessage(issuesFor({ drafts: [] })), /it has no email\./);
  assert.match(outboundPayloadInvalidMessage(issuesFor({ drafts: drafts.slice(0, 1), campaign: { campaignId: "c", recipients: [{ recipientId: "r1", followUpDueAt: now.toISOString() }], extra: 1 } })),
    /fields StoryBoard does not recognize/);
  assert.match(outboundPayloadInvalidMessage(issuesFor({
    drafts: drafts.slice(0, 1),
    campaign: { campaignId: "c", recipients: [{ recipientId: "r1", followUpDueAt: now.toISOString() }] },
    followUp: { campaignId: "c", step: 1, deliveryMode: "draft_only", recipients: [{ recipientId: "r1" }] }
  })), /saved as both a pitch and a follow-up\./);
  assert.match(outboundPayloadInvalidMessage(issuesFor(null)), /nothing readable was saved\./);
  assert.match(outboundPayloadInvalidMessage([]), /not in the expected format\. Nothing was sent\.$/);
  for (const text of [message, campaignFollowUpUnresolvedMessage([{ code: "campaign_not_found" }])]) {
    assert.doesNotMatch(text, /\b(?:changed|closed)\b/, "must not trip the web's changed/closed refusal patterns");
    assert.ok(text.length < 500);
  }
});

test("a readable 400 body survives operatorApiErrorMessage unchanged", () => {
  const message = campaignFollowUpUnresolvedMessage([{ code: "recipient_not_in_campaign", index: 0, recipientId: "r9" }]);
  assert.equal(message, "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing, and StoryBoard could not find that recipient in its campaign to set one. Nothing was sent.");
  const body = JSON.stringify({ message, error: "Bad Request", statusCode: 400 });
  assert.equal(operatorApiErrorMessage(body, "fallback"), message);
});

test("web helpers recognize only a 400 refusing a saved pitch", () => {
  const message = "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing. Nothing was sent.";
  const apiError = Object.assign(new Error(message), { status: 400 });
  assert.equal(savedPitchRefusalReason(apiError), "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing.");
  assert.equal(savedPitchRefusalText({ status: 400, message }),
    `This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing. Nothing was sent. ${SAVED_PITCH_REPAIR_STEP}`);
  assert.equal(SAVED_PITCH_REPAIR_STEP, "Ask for the saved pitch to be repaired, then try again.");
  assert.equal(savedPitchRefusalReason({ status: 409, message }), null);
  assert.equal(savedPitchRefusalReason({ status: 400, message: "Gmail is not connected for this band. Connect Gmail, then execute again. Nothing was sent." }), null);
  assert.equal(savedPitchRefusalText(null), null);
  assert.equal(savedPitchRefusalText("text"), null);
});

test("the log summary carries issue paths and codes only", () => {
  const issues = outboundEmailBatchPayloadSchema.safeParse({
    drafts: [{ message: { to: "", subject: "Private subject", body: "Private body" } }],
    campaign: { campaignId: "c", recipients: [{ recipientId: "r1" }] }
  }).error.issues;
  const summary = outboundPayloadIssueSummary(issues);
  assert.deepEqual(summary, [
    { path: "drafts.0.message.to", code: "too_small" },
    { path: "campaign.recipients.0.followUpDueAt", code: "invalid_type" }
  ]);
  assert.doesNotMatch(JSON.stringify(summary), /Private|example\.test|Invalid input/);
});
