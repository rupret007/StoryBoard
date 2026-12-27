import { isolatedGuardrails } from "./guardrail-store.mjs";
import { boundFixture, decisionFixture, reviewed } from "./helpers/approval-review.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { Logger } from "@nestjs/common";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};
const { ApprovalsService, parseOutboundPayload } = await load("approvals/approvals.service.js");
const MISSING_FOLLOW_UP = "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing. Nothing was sent.";

const forbidden = (label) => async () => { throw new Error(`${label} must not run`); };
const drafts = [{ message: { to: "booker@example.test", subject: "Private subject", body: "Private body" } }];
const pitch = (recipients, extra = {}) => ({
  drafts: drafts.map((draft) => ({ ...draft })),
  campaign: { campaignId: "campaign-1", deliveryMode: "send_on_execution", recipients },
  ...extra
});

function harness({ campaign = { id: "campaign-1", defaultFollowUpDays: 7, recipients: [{ id: "recipient-1", followUpDueAt: null }] }, existing = null } = {}) {
  const lookups = [];
  const created = [];
  const audits = [];
  const tx = {
    bookingCampaign: {
      findFirst: async (args) => {
        lookups.push(args);
        if (!campaign || args.where.id !== campaign.id || args.where.artistId !== "band-a") return null;
        return { ...campaign, recipients: campaign.recipients.filter((row) => args.select.recipients.where.id.in.includes(row.id)) };
      }
    },
    approvalRequest: {
      create: async ({ data }) => {
        const row = { id: `approval-${created.length + 1}`, ...data };
        created.push(row);
        return row;
      },
      upsert: async ({ create }) => {
        if (existing) return existing;
        const row = { ...create };
        created.push(row);
        return row;
      }
    },
    auditEvent: { create: async ({ data }) => { audits.push(data); return data; } }
  };
  const service = new ApprovalsService({ client: {} }, { log: forbidden("audit") }, {}, { enqueueApprovalNotify: forbidden("notify") });
  return { service, tx, lookups, created, audits };
}

test("createMany fills a missing campaign follow-up date from the campaign default inside the transaction", async (t) => {
  const warn = t.mock.method(Logger.prototype, "warn", () => undefined);
  const { service, tx, lookups, created, audits } = harness();
  const before = Date.now();
  const [row] = await service.createMany("band-a", [{
    title: "Send 1 pitch email(s)", actionType: "outbound_email_send_batch", status: "pending",
    payload: pitch([{ recipientId: "recipient-1" }])
  }], { tx });
  const due = Date.parse(row.payload.campaign.recipients[0].followUpDueAt);
  assert.ok(due >= before + 7 * 86_400_000 && due <= Date.now() + 7 * 86_400_000, "now + defaultFollowUpDays");
  assert.deepEqual(row.payload.drafts, drafts, "drafts are stored exactly as given");
  assert.equal(created.length, 1);
  assert.deepEqual(lookups[0].where, { id: "campaign-1", artistId: "band-a" }, "the campaign lookup is scoped to the band");
  assert.deepEqual(audits[0].metadata.followUpDueAtFilled, [{ recipientId: "recipient-1", source: "campaign_default" }]);
  const logged = warn.mock.calls.map((call) => String(call.arguments[0])).join("\n");
  assert.doesNotMatch(logged, /example\.test|Private/);
});

test("createMany prefers the recipient's own follow-up date", async (t) => {
  t.mock.method(Logger.prototype, "warn", () => undefined);
  const { service, tx } = harness({ campaign: { id: "campaign-1", defaultFollowUpDays: 7, recipients: [{ id: "recipient-1", followUpDueAt: new Date("2026-12-24T12:00:00.000Z") }] } });
  const [row] = await service.createMany("band-a", [{
    title: "Draft 1 pitch email(s)", actionType: "outbound_email_batch", payload: pitch([{ recipientId: "recipient-1", followUpDueAt: null }])
  }], { tx });
  assert.equal(row.payload.campaign.recipients[0].followUpDueAt, "2026-12-24T12:00:00.000Z");
});

test("createMany refuses a campaign pitch whose campaign cannot be found, with a readable 400 and nothing stored", async (t) => {
  const warn = t.mock.method(Logger.prototype, "warn", () => undefined);
  for (const campaign of [null, { id: "campaign-1", defaultFollowUpDays: 7, recipients: [] }]) {
    const { service, tx, created, audits } = harness({ campaign });
    await assert.rejects(
      service.createMany("band-a", [{ title: "Send", actionType: "outbound_email_send_batch", payload: pitch([{ recipientId: "recipient-1" }]) }], { tx }),
      (error) => {
        assert.equal(error.getStatus(), 400);
        assert.equal(typeof error.getResponse().message, "string");
        assert.match(error.message, /^This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing, and BandDuder could not find .+\. Nothing was sent\.$/);
        return true;
      }
    );
    assert.deepEqual(created, []);
    assert.deepEqual(audits, []);
  }
  assert.doesNotMatch(warn.mock.calls.map((call) => String(call.arguments[0])).join("\n"), /example\.test|Private/);
});

test("createMany leaves valid pitches, follow-ups and non-pitch approvals untouched without a campaign lookup", async () => {
  const { service, tx, lookups, created, audits } = harness();
  const valid = pitch([{ recipientId: "recipient-1", followUpDueAt: "2026-12-21T15:00:00.000Z" }]);
  const followUp = {
    drafts: drafts.map((draft) => ({ ...draft })),
    followUp: { campaignId: "campaign-1", step: 1, deliveryMode: "draft_only", recipients: [{ recipientId: "recipient-1" }] }
  };
  const reply = { drafts: drafts.map((draft) => ({ ...draft })), bookingReplyId: "reply-1" };
  const otherType = { campaign: { campaignId: "campaign-1", recipients: [{ recipientId: "recipient-1" }] } };
  await service.createMany("band-a", [
    { title: "Valid", actionType: "outbound_email_send_batch", payload: valid },
    { title: "Follow-up", actionType: "outbound_email_send_batch", payload: followUp },
    { title: "Reply", actionType: "outbound_email_batch", payload: reply },
    { title: "Other", actionType: "booking_agent_reply_review", payload: otherType }
  ], { tx });
  assert.deepEqual(lookups, []);
  assert.deepEqual(created.map((row) => row.payload), [valid, followUp, reply, otherType]);
  assert.ok(audits.every((audit) => !("followUpDueAtFilled" in audit.metadata)));
});

test("a repeat create with the same unfilled payload still matches its stored, filled approval", async (t) => {
  t.mock.method(Logger.prototype, "warn", () => undefined);
  const existing = {
    id: "approval-existing", artistId: "band-a", title: "Send", actionType: "outbound_email_send_batch", opportunityId: null, eventId: null,
    managerRecommendationId: null, sourceKey: "campaign-key",
    payload: pitch([{ recipientId: "recipient-1", followUpDueAt: "2026-12-01T00:00:00.000Z" }])
  };
  const { service, tx, audits } = harness({ existing });
  const [row] = await service.createMany("band-a", [{
    title: "Send", actionType: "outbound_email_send_batch", sourceKey: "campaign-key", payload: pitch([{ recipientId: "recipient-1" }])
  }], { tx });
  assert.equal(row.id, "approval-existing");
  assert.deepEqual(audits, [], "no new approval was created");
});

const warnings = (warn) => warn.mock.calls.map((call) => String(call.arguments[0]));
function assertSafeWarning(text, approvalId, stage) {
  assert.match(text, new RegExp(`"approvalId":"${approvalId}"`));
  assert.match(text, new RegExp(`"stage":"${stage}"`));
  assert.match(text, /"path":"campaign\.recipients\.0\.followUpDueAt","code":"invalid_type"/);
  assert.doesNotMatch(text, /example\.test|Private|Invalid input/, "no addresses, message text or raw zod messages");
}

function approvalService(row) {
  const findFirst = async () => structuredClone(row);
  const client = {
    ...decisionFixture(findFirst), artistMembership: { findUnique: async () => ({ role: "owner" }) },
    approvalRequest: { findFirst, updateMany: forbidden("approval update") },
    $transaction: async work => work(client)
  };
  return reviewed(new ApprovalsService({ client }, { log: forbidden("audit") },
    { resolveForArtist: async () => ({ gmail: { mode: "mock" } }) }, { enqueueApprovalNotify: forbidden("notify") }));
}
const savedPitch = (patch = {}) => boundFixture({
  id: "approval-7", artistId: "band-a", title: "Send 1 pitch email(s)", actionType: "outbound_email_send_batch", status: "pending",
  executionAttemptedAt: null, updatedAt: new Date("2026-12-10T00:00:00.000Z"), payload: pitch([{ recipientId: "recipient-1" }]), ...patch
});

test("parseOutboundPayload refuses a missing follow-up date with a readable string and a PII-free warning", (t) => {
  const warn = t.mock.method(Logger.prototype, "warn", () => undefined);
  assert.throws(() => parseOutboundPayload(pitch([{ recipientId: "recipient-1" }]), "approval-7"), (error) => {
    assert.equal(error.getStatus(), 400);
    assert.equal(error.message, MISSING_FOLLOW_UP);
    assert.equal(error.getResponse().message, MISSING_FOLLOW_UP, "the body carries a string message for operatorApiErrorMessage");
    return true;
  });
  assert.equal(warn.mock.callCount(), 1);
  assertSafeWarning(warnings(warn)[0], "approval-7", "execute");
  assert.equal(parseOutboundPayload(pitch([{ recipientId: "recipient-1", followUpDueAt: "2026-12-21T15:00:00.000Z" }])).campaign.recipients.length, 1);
});

test("approve keeps a campaign pitch with a missing follow-up date pending and says why", async (t) => {
  const warn = t.mock.method(Logger.prototype, "warn", () => undefined);
  for (const [row, options] of [[savedPitch(), undefined], [savedPitch({ actionType: "outbound_email_batch" }), { send: true }]]) {
    await assert.rejects(approvalService(row).approve("band-a", row.id, "owner@example.test", "owner-a", options), (error) => {
      assert.equal(error.getStatus(), 400);
      assert.equal(error.message, MISSING_FOLLOW_UP);
      return true;
    });
  }
  for (const text of warnings(warn)) assertSafeWarning(text, "approval-7", "approve");
  assert.equal(warn.mock.callCount(), 2);
});

test("an approved-to-send review of a saved pitch with a missing follow-up date is refused readably", async (t) => {
  const warn = t.mock.method(Logger.prototype, "warn", () => undefined);
  const row = savedPitch({ actionType: "outbound_email_batch", status: "pending" });
  const service = approvalService(row);
  await assert.rejects(service.approve("band-a", row.id, "owner@example.test", "owner-a", { send: true }), (error) => {
    assert.equal(error.message, MISSING_FOLLOW_UP);
    return true;
  });
  assertSafeWarning(warnings(warn)[0], "approval-7", "approve");

  const notAPitch = savedPitch({ actionType: "booking_hold_request", payload: { holdPlaced: false } });
  await assert.rejects(approvalService(notAPitch)
    .approve("band-a", notAPitch.id, "owner@example.test", "owner-a", { send: true }), /Only a pending campaign pitch/, "the existing message for non-pitch approvals is unchanged");
});

test("execute refuses an approved pitch with a missing follow-up date before claiming it", async (t) => {
  const warn = t.mock.method(Logger.prototype, "warn", () => undefined);
  const row = savedPitch({ status: "approved" });
  await assert.rejects(approvalService(row).executeApproved("band-a", row.id, "owner@example.test", { actorOperatorId: "owner-a" }), (error) => {
    assert.equal(error.getStatus(), 400);
    assert.equal(error.message, MISSING_FOLLOW_UP);
    return true;
  });
  assertSafeWarning(warnings(warn)[0], "approval-7", "execute");
});

test("createMany refuses a campaign pitch whose present follow-up date is malformed, with a readable 400 and nothing stored", async (t) => {
  t.mock.method(Logger.prototype, "warn", () => undefined);
  for (const bad of ["tomorrow", "2026-13-40", "2026-12-24 12:00:00", 42, { at: "soon" }]) {
    const { service, tx, created } = harness();
    await assert.rejects(service.createMany("band-a", [{
      title: "Send", actionType: "outbound_email_send_batch", payload: pitch([{ recipientId: "recipient-1", followUpDueAt: bad }])
    }], { tx }), (error) => {
      assert.equal(error.getStatus(), 400);
      assert.equal(error.message, "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is not a valid date. Nothing was sent.");
      return true;
    }, String(bad));
    assert.deepEqual(created, []);
  }
});

test("a repeat create with the same source key returns a legacy stored row that is itself still missing its follow-up date", async (t) => {
  t.mock.method(Logger.prototype, "warn", () => undefined);
  const existing = {
    id: "approval-legacy", artistId: "band-a", title: "Send", actionType: "outbound_email_send_batch", opportunityId: null, eventId: null,
    managerRecommendationId: null, sourceKey: "campaign-key",
    payload: pitch([{ recipientId: "recipient-1" }])
  };
  const { service, tx, audits } = harness({ existing });
  const [row] = await service.createMany("band-a", [{
    title: "Send", actionType: "outbound_email_send_batch", sourceKey: "campaign-key", payload: pitch([{ recipientId: "recipient-1" }])
  }], { tx });
  assert.equal(row.id, "approval-legacy");
  assert.deepEqual(audits, [], "no new approval was created");
});

test("a repeat create with the same source key but different work is still refused, even when the stored row is a legacy unfilled one", async (t) => {
  t.mock.method(Logger.prototype, "warn", () => undefined);
  const existing = {
    id: "approval-legacy", artistId: "band-a", title: "Send", actionType: "outbound_email_send_batch", opportunityId: null, eventId: null,
    managerRecommendationId: null, sourceKey: "campaign-key",
    payload: pitch([{ recipientId: "recipient-1" }])
  };
  const { service, tx } = harness({ existing });
  await assert.rejects(service.createMany("band-a", [{
    title: "Send", actionType: "outbound_email_send_batch", sourceKey: "campaign-key", payload: { ...pitch([{ recipientId: "recipient-1" }]), drafts: [{ message: { to: "other@example.test", subject: "Different subject", body: "Different body" } }] }
  }], { tx }), /already used for different work/);
});

function approvingService(row) {
  const state = { row: structuredClone(row), updates: 0 };
  const tx = {
    artistMembership: { findUnique: async () => ({ role: "owner" }) },
    ...decisionFixture(async () => structuredClone(state.row)),
    approvalRequest: {
      findFirst: async () => structuredClone(state.row),
      updateMany: async ({ data }) => { state.updates += 1; state.row = { ...state.row, ...data }; return { count: 1 }; },
      findUniqueOrThrow: async () => structuredClone(state.row)
    },
    auditEvent: { create: async ({ data }) => data }
  };
  const service = new ApprovalsService(
    { client: { artistMembership: { findUnique: async () => ({ role: "owner" }) }, approvalRequest: { findFirst: async () => structuredClone(state.row) }, $transaction: async (work) => work(tx) } },
    { log: async () => undefined },
    { resolveForArtist: async () => ({ gmail: { mode: "real" } }), artistHasGoogleConnection: async () => true },
    { enqueueApprovalNotify: async () => undefined }, undefined, isolatedGuardrails()
  );
  return { service: reviewed(service), state };
}
const validRecipients = [{ recipientId: "recipient-1", followUpDueAt: "2026-12-21T15:00:00.000Z" }];

test("approve accepts a valid pending campaign pitch and a valid proposed one", async (t) => {
  t.mock.method(Logger.prototype, "warn", () => undefined);
  for (const status of ["pending", "proposed"]) {
    const row = savedPitch({ status, payload: pitch(validRecipients) });
    const { service, state } = approvingService(row);
    const result = await service.approve("band-a", row.id, "owner@example.test", "owner-a");
    assert.equal(result.status, "approved", status);
    assert.equal(state.updates, 1, status);
  }
});

test("approve refuses a proposed campaign pitch with a missing follow-up date and says why", async (t) => {
  const warn = t.mock.method(Logger.prototype, "warn", () => undefined);
  const row = savedPitch({ status: "proposed" });
  await assert.rejects(approvalService(row).approve("band-a", row.id, "owner@example.test", "owner-a"), (error) => {
    assert.equal(error.getStatus(), 400);
    assert.equal(error.message, MISSING_FOLLOW_UP);
    return true;
  });
  assertSafeWarning(warnings(warn)[0], "approval-7", "approve");
});
