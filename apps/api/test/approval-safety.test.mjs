import { boundFixture, decisionFixture, reviewed } from "./helpers/approval-review.mjs";
import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};
const [approvalsMod, logisticsMod] = await Promise.all([
  load("approvals/approvals.service.js"),
  load("operations/event-logistics.js")
]);

function fakeHarness({
  approval,
  event = null,
  opportunity = null,
  reply = null,
  laterReply = null,
  recommendation = null,
  membershipRole = "owner",
  failSuccessAudit = false,
  driveExecution = null,
  calendar = { mode: "mock", source: "simulation" },
  social = undefined,
  contactRows = [],
  timeOffRows = [],
  prospectRows = [],
  optOutRows = [],
  venueRows = [{ id: "venue-1", artistId: "artist-1" }]
} = {}) {
  const approvals = new Map(approval ? [[approval.id, approval]] : []);
  const events = new Map(event ? [[event.id, event]] : []);
  const opportunities = new Map(opportunity ? [[opportunity.id, { ...opportunity, stage: opportunity.stage ?? "target" }]] : []);
  const replies = new Map(reply ? [[reply.id, reply]] : []);
  if (laterReply) replies.set(laterReply.id, laterReply);
  const recommendations = new Map(
    recommendation ? [[recommendation.id, recommendation]] : []
  );
  const auditEvents = [];
  const notifications = [];
  const membershipLookups = [];
  const reconciliationReceipts = [];
  const providerCalls = { calendar: 0, drive: 0 };
  const matches = (row, where = {}) => {
    if (where.id?.in ? !where.id.in.includes(row.id) : where.id !== undefined && row.id !== where.id) return false;
    if (where.artistId !== undefined && row.artistId !== where.artistId) return false;
    if (where.managerRecommendationId !== undefined && row.managerRecommendationId !== where.managerRecommendationId) return false;
    if (where.executionAttemptedAt === null && row.executionAttemptedAt !== null) return false;
    if (where.status !== undefined) {
      if (typeof where.status === "string" && row.status !== where.status) return false;
      if (where.status?.in && !where.status.in.includes(row.status)) return false;
    }
    if (where.updatedAt && row.updatedAt?.getTime() !== where.updatedAt.getTime()) return false;
    for (const key of ["type", "title", "startsAt", "endsAt", "timezone"]) {
      if (where[key] === undefined) continue;
      const left = row[key];
      const right = where[key];
      if (left instanceof Date && right instanceof Date) {
        if (left.getTime() !== right.getTime()) return false;
      } else if (left !== right) return false;
    }
    if (where.calendarEventId === null && row.calendarEventId !== null) return false;
    if (where.driveFolderUrl === null && row.driveFolderUrl !== null) return false;
    return true;
  };
  const approvalDelegate = {
    findFirst: async ({ where }) => [...approvals.values()].find((row) => matches(row, where)) ?? null,
    findMany: async ({ where }) => [...approvals.values()]
      .filter((row) => matches(row, where))
      .map((row) => ({ ...row, reconciliations: row.reconciliations ?? [] })),
    findUniqueOrThrow: async ({ where }) => {
      const row = approvals.get(where.id);
      if (!row) throw new Error("missing approval");
      return row;
    },
    create: async ({ data }) => {
      const row = { id: `approval-${approvals.size + 1}`, executionAttemptedAt: null, approvedAt: null, approvedBy: null, reconciliations: [], createdAt: new Date(), updatedAt: new Date(), ...data };
      approvals.set(row.id, row);
      return row;
    },
    upsert: async ({ where, create }) => {
      const key = where.artistId_sourceKey;
      const existing = [...approvals.values()].find((row) => row.artistId === key.artistId && row.sourceKey === key.sourceKey);
      if (existing) return existing;
      const row = { executionAttemptedAt: null, approvedAt: null, approvedBy: null, reconciliations: [], createdAt: new Date(), updatedAt: new Date(), ...create };
      approvals.set(row.id, row);
      return row;
    },
    updateMany: async ({ where, data }) => {
      const rows = [...approvals.values()].filter((row) => matches(row, where));
      for (const row of rows) Object.assign(row, data, { updatedAt: new Date() });
      return { count: rows.length };
    },
    update: async ({ where, data }) => {
      const row = approvals.get(where.id);
      if (!row) throw new Error("missing approval");
      Object.assign(row, data, { updatedAt: new Date() });
      return row;
    }
  };
  const bandEventDelegate = {
    findMany: async () => [],
    count: async ({ where }) => [...events.values()].filter((row) => matches(row, where)).length,
    findFirst: async ({ where, include }) => {
      const row = [...events.values()].find((candidate) => matches(candidate, where) &&
        (where.opportunityId === undefined || candidate.opportunityId === where.opportunityId));
      return row ? { ...row, ...(include?.approvals && { approvals: [] }) } : null;
    },
    upsert: async ({ where, create, update }) => {
      const existing = [...events.values()].find(
        (candidate) => candidate.opportunityId === where.opportunityId
      );
      if (existing) {
        Object.assign(existing, update);
        return { ...existing };
      }
      const row = {
        id: `event-${events.size + 1}`,
        ...create
      };
      events.set(row.id, row);
      return { ...row };
    },
    updateMany: async ({ where, data }) => {
      const rows = [...events.values()].filter((row) => matches(row, where));
      for (const row of rows) Object.assign(row, data, { updatedAt: new Date(row.updatedAt.getTime() + 1) });
      return { count: rows.length };
    }
  };
  const bookingOpportunityDelegate = {
    findMany: async () => [],
    count: async ({ where }) => {
      if (!where?.id?.in) {
        return [...opportunities.values()].filter((candidate) => candidate.artistId === where.artistId).length;
      }
      return [...opportunities.values()].filter((candidate) => where.id.in.includes(candidate.id) && candidate.artistId === where.artistId).length;
    },
    findFirst: async ({ where }) => {
      const row = [...opportunities.values()].find((candidate) => candidate.id === where.id && candidate.artistId === where.artistId);
      if (!row) return null;
      return { ...row };
    },
    update: async ({ where, data }) => {
      const row = [...opportunities.values()].find((candidate) => candidate.id === where.id);
      if (!row) throw new Error("missing opportunity");
      Object.assign(row, data);
      return { ...row };
    }
  };
  const bookingReplyDelegate = {
    findMany: async ({ where }) => [...replies.values()].filter((row) => row.artistId === where.artistId && row.opportunityId === where.opportunityId),
    findFirst: async ({ where }) => {
      if (where.intent?.in) return [...replies.values()].find(row => row.artistId === where.artistId &&
        row.opportunityId === where.opportunityId && row.id !== where.id.not &&
        row.receivedAt >= where.receivedAt.gte && where.intent.in.includes(row.intent)) ?? null;
      const row = [...replies.values()].find((candidate) => candidate.id === where.id && candidate.artistId === where.artistId);
      return row ? { ...row } : null;
    }
  };
  const managerRecommendationDelegate = {
    count: async ({ where }) => [...recommendations.values()].filter((row) => row.id && where.id.in.includes(row.id) && row.artistId === where.managerRun.artistId).length,
    findFirst: async ({ where }) => {
      const row = recommendations.get(where.id);
      return row?.artistId === where.managerRun.artistId ? row : null;
    },
    update: async ({ where, data }) => {
      const row = recommendations.get(where.id);
      if (!row) throw new Error("missing recommendation");
      Object.assign(row, data);
      return row;
    }
  };
  const client = {
    artistMembership: { findUnique: async ({ where }) => {
      membershipLookups.push(where);
      return { role: membershipRole };
    } },
    ...decisionFixture(approvalDelegate.findFirst),
    approvalRequest: approvalDelegate,
    approvalReconciliation: {
      findUnique: async ({ where }) => {
        const key = where.artistId_idempotencyKey;
        return reconciliationReceipts.find(
          (row) =>
            row.artistId === key.artistId &&
            row.idempotencyKey === key.idempotencyKey
        ) ?? null;
      },
      findMany: async ({ where }) =>
        reconciliationReceipts.filter(
          (row) =>
            row.artistId === where.artistId &&
            row.approvalId === where.approvalId
        ),
      findFirst: async ({ where }) =>
        reconciliationReceipts.find(
          (row) =>
            row.artistId === where.artistId &&
            row.approvalId === where.approvalId &&
            where.outcome.in.includes(row.outcome)
        ) ?? null,
      create: async ({ data }) => {
        const row = {
          id: `reconciliation-${reconciliationReceipts.length + 1}`,
          ...data,
          createdAt: new Date()
        };
        reconciliationReceipts.push(row);
        return row;
      }
    },
    auditEvent: { create: async ({ data }) => (auditEvents.push(data), data) },
    managerSettings: { findUnique: async () => null },
    memberUnavailability: { findMany: async () => timeOffRows },
    memberUnavailabilityRule: { findMany: async () => [] },
    bandEvent: bandEventDelegate,
    bookingOpportunity: bookingOpportunityDelegate,
    bookingReply: bookingReplyDelegate,
    managerRecommendation: managerRecommendationDelegate,
    contact: {
      findFirst: async ({ where }) => contactRows.find((row) => row.artistId === where.artistId && row.email?.toLowerCase() === where.email.equals.toLowerCase()) ?? null,
      create: async ({ data }) => { const row = { id: `contact-${contactRows.length + 1}`, ...data }; contactRows.push(row); return { id: row.id }; }
    },
    bookingProspect: {
      findFirst: async ({ where }) => prospectRows.find((row) => row.id === where.id && row.artistId === where.artistId) ?? null,
      updateMany: async ({ where, data }) => {
        const row = prospectRows.find((item) => item.id === where.id && item.artistId === where.artistId);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }
    },
    bookingOptOut: { findMany: async ({ where }) => optOutRows.filter((row) => row.artistId === where.artistId) },
    venue: { findFirst: async ({ where }) => venueRows.find((row) => row.id === where.id && row.artistId === where.artistId) ?? null },
    $transaction: async (callback) => callback(client)
  };
  const adapters = {
    gmail: { mode: "mock", draftMessage: async () => { throw new Error("unused"); }, sendMessage: async () => { throw new Error("unused"); } },
    calendarSource: calendar.source,
    calendar: { mode: calendar.mode, proposeHold: async () => (providerCalls.calendar += 1, { eventId: "calendar-1", htmlLink: "https://calendar.test/1" }) },
    drive: { mode: "mock", ensureStoryboardFolder: async () => {
      providerCalls.drive += 1;
      if (driveExecution) return driveExecution();
      return { folderId: "folder-1", webViewLink: "https://drive.test/folder-1" };
    } }
  };
  const service = new approvalsMod.ApprovalsService(
    { client },
    { log: async (input) => {
      if (failSuccessAudit && input.action === "approval.execution.succeeded") throw new Error("audit unavailable");
      auditEvents.push(input);
      return input;
    } },
    { resolveForArtist: async () => adapters },
    { enqueueApprovalNotify: async (input) => notifications.push(input) },
    social
  );
  return { service: Object.assign(Object.create(service), reviewed(service, "operator-1")), approvals, opportunities, events, recommendations, auditEvents, notifications, providerCalls, reconciliationReceipts, membershipLookups };
}

function approvalRow(overrides = {}) {
  return boundFixture({
    id: "approval-1",
    artistId: "artist-1",
    opportunityId: null,
    eventId: null,
    managerRecommendationId: null,
    sourceKey: null,
    title: "External work",
    status: "pending",
    actionType: "drive_ensure_folder",
    payload: { folderName: "Band files" },
    proposedBy: "owner@test.invalid",
    approvedBy: null,
    approvedAt: null,
    executionAttemptedAt: null,
    reconciliations: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides
  });
}

function recommendationRow(overrides = {}) {
  return { id: "recommendation-1", artistId: "artist-1", outcome: "suggested", outcomeReason: null, ...overrides };
}

for (const status of ["pending", "proposed"]) {
  test(`a member cannot reject ${status} social work even with an owner label`, async () => {
    const approval = approvalRow({ status, actionType: "social_post_batch", payload: { postId: "post-1" } });
    const before = structuredClone(approval);
    const harness = fakeHarness({ approval, membershipRole: "member" });

    await assert.rejects(
      () => harness.service.reject("artist-1", approval.id, "owner@test.invalid", "Cancel it", "member-1"),
      (error) => error.getStatus() === 403 && /permission/.test(error.message)
    );

    assert.deepEqual(harness.membershipLookups, [{ operatorId_artistId: { operatorId: "member-1", artistId: "artist-1" } }]);
    assert.deepEqual(approval, before);
    assert.equal(harness.auditEvents[0].metadata.outcome, "forbidden");
    assert.deepEqual(harness.notifications, []);
    assert.deepEqual(harness.providerCalls, { calendar: 0, drive: 0 });
  });

  test(`an owner can reject ${status} social work and records the decision`, async () => {
    const payload = { postId: "post-1", targets: [{ targetId: "target-1", caption: "Reviewed words" }] };
    const approval = approvalRow({ status, actionType: "social_post_batch", payload });
    const harness = fakeHarness({ approval, membershipRole: "owner" });

    const result = await harness.service.reject("artist-1", approval.id, "owner@test.invalid", "Needs revision", "owner-1");

    assert.deepEqual(harness.membershipLookups, [{ operatorId_artistId: { operatorId: "owner-1", artistId: "artist-1" } }]);
    assert.equal(result.status, "rejected");
    assert.equal(approval.status, "rejected");
    assert.equal(approval.approvedBy, "owner@test.invalid");
    assert.ok(approval.approvedAt instanceof Date);
    assert.deepEqual(approval.payload, { ...payload, rejectionReason: "Needs revision" });
    assert.deepEqual(harness.auditEvents.filter(e => e.action === "approval.rejected"), [{
      artistId: "artist-1", severity: "warning", aggregateType: "ApprovalRequest", aggregateId: approval.id,
      action: "approval.rejected", actorLabel: "owner@test.invalid", actorOperatorId: "owner-1",
      metadata: { actionType: "social_post_batch" }
    }]);
    assert.deepEqual(harness.notifications, [{ artistId: "artist-1", approvalId: approval.id, event: "rejected" }]);
    assert.deepEqual(harness.providerCalls, { calendar: 0, drive: 0 });
  });
}

test("idempotent approval creation reuses intent, attaches only an unlinked recommendation, and notifies once", async () => {
  const recommendation = recommendationRow();
  const harness = fakeHarness({ recommendation });
  const spec = { title: "Create folder", actionType: "drive_ensure_folder", payload: { folderName: "Show" }, sourceKey: "source-1", proposedBy: "owner@test.invalid" };
  const first = await harness.service.createMany("artist-1", [spec]);
  first[0].payload = { ...first[0].payload, dryRunPreview: { at: new Date().toISOString() } };
  const second = await harness.service.createMany("artist-1", [{ ...spec, managerRecommendationId: recommendation.id }]);
  assert.equal(second[0].id, first[0].id);
  assert.equal(second[0].managerRecommendationId, recommendation.id);
  assert.equal(recommendation.outcome, "accepted");
  assert.equal(recommendation.outcomeReason, "approval_prepared");
  assert.equal(harness.auditEvents.filter((row) => row.action === "approval.created").length, 1);
  assert.equal(harness.notifications.filter((row) => row.event === "created").length, 1);
  await assert.rejects(
    () => harness.service.createMany("artist-1", [{ ...spec, title: "Different work" }]),
    /different work/i
  );
});

test("reject is compare-and-set and reconciles a linked recommendation once", async () => {
  const recommendation = recommendationRow({ outcome: "accepted", outcomeReason: "approval_prepared" });
  const approval = approvalRow({ managerRecommendationId: recommendation.id });
  const harness = fakeHarness({ approval, recommendation });
  await harness.service.reject("artist-1", approval.id, "owner@test.invalid", "Not now", "operator-1");
  await assert.rejects(
    () => harness.service.reject("artist-1", approval.id, "owner@test.invalid"),
    /already rejected/i
  );
  assert.equal(approval.status, "rejected");
  assert.equal(recommendation.outcome, "dismissed");
  assert.equal(recommendation.outcomeReason, "approval_rejected");
  assert.equal(harness.notifications.filter((row) => row.event === "rejected").length, 1);
});

test("dry run does not consume the execution claim and a real execution remains one-shot", async () => {
  const recommendation = recommendationRow({ outcome: "accepted", outcomeReason: "approval_prepared" });
  const approval = approvalRow({ status: "approved", managerRecommendationId: recommendation.id });
  const harness = fakeHarness({ approval, recommendation });
  await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid", { dryRun: true });
  assert.equal(approval.executionAttemptedAt, null);
  assert.equal(harness.providerCalls.drive, 0);
  await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(harness.providerCalls.drive, 1);
  assert.equal(approval.status, "executed");
  assert.equal(recommendation.outcome, "completed");
  assert.equal(recommendation.outcomeReason, "action_executed");
  await assert.rejects(
    () => harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid"),
    /already executed/i
  );
  assert.equal(harness.providerCalls.drive, 1);
});

test("an in-flight provider execution cannot be reconciled before its one-shot claim finalizes", async () => {
  let releaseProvider;
  let providerEntered;
  const entered = new Promise((resolve) => {
    providerEntered = resolve;
  });
  const blockedProvider = new Promise((resolve) => {
    releaseProvider = resolve;
  });
  const approval = approvalRow({ status: "approved" });
  const harness = fakeHarness({
    approval,
    driveExecution: async () => {
      providerEntered();
      await blockedProvider;
      return {
        folderId: "folder-1",
        webViewLink: "https://drive.test/folder-1"
      };
    }
  });

  const execution = harness.service.executeApproved(
    "artist-1",
    approval.id,
    "owner@test.invalid"
  );
  await entered;
  assert.equal(approval.status, "approved");
  assert.equal(approval.executionAttemptedAt instanceof Date, true);
  await assert.rejects(
    harness.service.recordReconciliation(
      "artist-1",
      approval.id,
      {
        outcome: "still_unknown",
        note: "Checked the provider console while the request was still running.",
        checkedLocation: "Google Drive web interface",
        providerReference: null,
        observedAt: new Date().toISOString(),
        idempotencyKey: "aa064cf1-582f-4842-a98b-6d0da170cbf6"
      },
      "owner@test.invalid",
      "operator-1"
    ),
    /execution is still in progress/i
  );
  assert.equal(harness.reconciliationReceipts.length, 0);

  releaseProvider();
  const finalized = await execution;
  assert.equal(finalized.status, "executed");
  assert.equal(approval.status, "executed");
  assert.equal(harness.providerCalls.drive, 1);
  await assert.rejects(
    harness.service.recordReconciliation(
      "artist-1",
      approval.id,
      {
        outcome: "still_unknown",
        note: "Checked the completed provider request after it finalized.",
        checkedLocation: "Google Drive web interface",
        providerReference: null,
        observedAt: new Date().toISOString(),
        idempotencyKey: "71da3f8c-e1ba-49e3-83e1-ef2920de2ce4"
      },
      "owner@test.invalid",
      "operator-1"
    ),
    /does not have an uncertain or failed execution/i
  );
});

test("an approved non-executable record never consumes an execution claim", async () => {
  const approval = approvalRow({
    status: "approved",
    actionType: "release_checklist_draft",
    payload: { steps: ["Confirm release date"] }
  });
  const harness = fakeHarness({ approval });
  await assert.rejects(
    () =>
      harness.service.executeApproved(
        "artist-1",
        approval.id,
        "owner@test.invalid"
      ),
    /execution not enabled/i
  );
  assert.equal(approval.executionAttemptedAt, null);
  assert.deepEqual(harness.providerCalls, { calendar: 0, drive: 0 });
  assert.equal(
    harness.auditEvents.some(
      (event) => event.action === "approval.execution.started"
    ),
    false
  );
});

test("booking reply confirmation execution confirms opportunity and upserts gig event", async () => {
  const opportunity = {
    id: "opp-1",
    artistId: "artist-1",
    title: "Studio Room Fridays",
    stage: "outreach",
    targetDate: new Date("2027-04-02T01:00:00.000Z"),
    venueId: "venue-1",
    venue: { id: "venue-1", name: "The Room" }
  };
  const reply = {
    id: "reply-1",
    artistId: "artist-1",
    opportunityId: "opp-1",
    intent: "offer", receivedAt: new Date(), termsAppliedAt: new Date().toISOString()
  };
  const approval = approvalRow({
    id: "approval-1",
    status: "approved",
    actionType: "booking_reply_confirm",
    payload: {
      replyId: reply.id,
      opportunityId: opportunity.id
    },
    opportunityId: opportunity.id
  });
  const harness = fakeHarness({ approval, opportunity, reply });
  const { opportunities } = harness;

  const result = await harness.service.executeApproved(
    "artist-1",
    approval.id,
    "owner@test.invalid"
  );

  assert.equal(result.status, "executed");
  const persistedOpportunity = opportunities.get(opportunity.id);
  assert.equal(persistedOpportunity?.stage, "confirmed");
  assert.equal(result.payload.executionResult.opportunityId, opportunity.id);
  assert.equal(harness.auditEvents.some((row) => row.action === "booking_reply.confirmed"), true);
  const eventRows = [...harness.events.values()];
  assert.equal(eventRows.length, 1);
  assert.equal(eventRows[0].opportunityId, opportunity.id);
  assert.equal(eventRows[0].status, "confirmed");
  assert.equal(eventRows[0].locationName, "The Room");
  assert.equal(harness.auditEvents.some((row) => row.action === "booking.stage_changed"), true);
});

test("a previously prepared booking confirmation cannot book a date now on second hold", async () => {
  const opportunity = {
    id: "opp-1", artistId: "artist-1", stage: "hold", title: "Example Pavilion",
    targetDate: new Date("2027-04-02T12:00:00.000Z"), venueId: null
  };
  const reply = {
    id: "reply-1", artistId: "artist-1", opportunityId: opportunity.id, intent: "offer", receivedAt: new Date(), termsAppliedAt: new Date(),
    evidence: [{ venueHolds: [{ date: "2027-04-02", position: 2, challenged: false }] }]
  };
  const approval = approvalRow({
    status: "approved", actionType: "booking_reply_confirm", opportunityId: opportunity.id,
    payload: { replyId: reply.id, opportunityId: opportunity.id }
  });
  const harness = fakeHarness({ approval, opportunity, reply });
  const updated = await harness.service.executeApproved("artist-1", approval.id, "owner@example.test");
  assert.equal(updated.status, "failed");
  assert.match(updated.payload.executionError, /second hold/);
  assert.equal(harness.opportunities.get(opportunity.id).stage, "hold");
  assert.equal(harness.events.size, 0);
});

test("booking reply confirmation preserves the event schedule of an already-confirmed booking", async () => {
  const opportunity = {
    id: "opp-1", artistId: "artist-1", stage: "confirmed", title: "Studio Room Fridays",
    targetDate: new Date("2027-04-02T12:00:00.000Z"), venueId: null
  };
  const event = {
    id: "event-1", artistId: "artist-1", opportunityId: opportunity.id,
    type: "gig", status: "confirmed", title: "Friday show",
    startsAt: new Date("2027-04-03T01:00:00.000Z"),
    endsAt: new Date("2027-04-03T03:00:00.000Z"), timezone: "America/Chicago"
  };
  const reply = { id: "reply-1", artistId: "artist-1", opportunityId: opportunity.id, intent: "offer", receivedAt: new Date(), termsAppliedAt: new Date() };
  const approval = approvalRow({
    status: "approved", actionType: "booking_reply_confirm", opportunityId: opportunity.id,
    payload: { replyId: reply.id, opportunityId: opportunity.id }
  });
  const harness = fakeHarness({ approval, opportunity, event, reply });
  const before = { ...event };

  const execute = () => harness.service.executeApproved("artist-1", approval.id, "owner@example.test");
  const result = await execute();
  assert.equal(result.status, "executed");
  assert.equal(result.payload.executionResult.eventId, event.id);
  assert.equal(result.payload.executionResult.wasAlreadyConfirmed, true);
  await assert.rejects(execute, /approval already executed/i);
  assert.equal(harness.events.size, 1);
  assert.deepEqual(harness.events.get(event.id), before);

  const draftApproval = approvalRow({
    status: "approved", actionType: "booking_reply_confirm", opportunityId: opportunity.id,
    payload: { replyId: reply.id, opportunityId: opportunity.id }
  });
  const draft = { ...before, status: "draft" };
  const draftHarness = fakeHarness({ approval: draftApproval, opportunity, event: draft, reply });
  const promoted = await draftHarness.service.executeApproved("artist-1", draftApproval.id, "owner@example.test");
  assert.equal(promoted.status, "executed");
  assert.deepEqual(draftHarness.events.get(event.id), before);
  const calendarDrafts = [...draftHarness.approvals.values()].filter((row) => row.actionType === "calendar_hold_batch");
  assert.deepEqual(calendarDrafts.map((row) => [row.eventId, row.status]), [[event.id, "pending"]]);
  assert.equal(draftHarness.providerCalls.calendar, 0);
});

test("booking reply confirmation execution fails if reply terms were not applied", async () => {
  const opportunity = {
    id: "opp-1",
    artistId: "artist-1",
    title: "Studio Room Fridays",
    stage: "outreach",
    targetDate: new Date("2027-04-02T01:00:00.000Z"),
    venueId: null
  };
  const reply = {
    id: "reply-1",
    artistId: "artist-1",
    opportunityId: "opp-1",
    termsAppliedAt: null
  };
  const approval = approvalRow({
    id: "approval-1",
    status: "approved",
    actionType: "booking_reply_confirm",
    payload: {
      replyId: reply.id,
      opportunityId: opportunity.id
    },
    opportunityId: opportunity.id
  });
  const harness = fakeHarness({ approval, opportunity, reply });

  const result = await harness.service.executeApproved(
    "artist-1",
    approval.id,
    "owner@test.invalid"
  );

  assert.equal(result.status, "failed");
  assert.equal(opportunity.stage, "outreach");
  assert.equal(harness.events.size, 0);
  assert.equal(result.payload.executionError.includes("Apply terms before confirming"), true);
});

test("a booking reply confirmation checks current time off before creating the gig", async () => {
  const opportunity = { id: "opp-1", artistId: "artist-1", stage: "offer", title: "Example Show",
    targetDate: new Date("2031-02-03T12:00:00Z"), venueId: null };
  const reply = { id: "reply-1", artistId: "artist-1", opportunityId: opportunity.id, intent: "offer", receivedAt: new Date(), termsAppliedAt: new Date() };
  const approval = approvalRow({
    status: "approved", actionType: "booking_reply_confirm", opportunityId: opportunity.id,
    payload: { opportunityId: opportunity.id, replyId: reply.id }
  });
  const day = new Date("2031-02-03");
  const harness = fakeHarness({ approval, opportunity, reply, timeOffRows: [
    { bandMemberId: "member-a", bandMember: { name: "Example Drummer" }, startsOn: day, endsOn: day }
  ] });
  const result = await harness.service.executeApproved(opportunity.artistId, approval.id, "owner@example.test");
  assert.equal(result.status, "failed");
  assert.equal(harness.events.size, 0);
  assert.equal(harness.opportunities.get(opportunity.id).stage, "offer");
  assert.equal(harness.providerCalls.calendar, 0);
});

test("event logistics rejects a stale fingerprint before provider work", async () => {
  const event = {
    id: "event-1", artistId: "artist-1", opportunityId: null, type: "gig", title: "Friday show", status: "confirmed",
    startsAt: new Date("2027-01-02T01:00:00.000Z"), endsAt: new Date("2027-01-02T03:00:00.000Z"), timezone: "America/Chicago",
    calendarEventId: null, driveFolderUrl: null, updatedAt: new Date()
  };
  const fingerprint = logisticsMod.eventLogisticsFingerprint(event);
  const sourceKey = logisticsMod.eventLogisticsApprovalSourceKey(event.id, fingerprint, "calendar", 1);
  const recommendation = recommendationRow({ outcome: "accepted", outcomeReason: "approval_prepared" });
  const approval = approvalRow({
    status: "approved", eventId: event.id, managerRecommendationId: recommendation.id, sourceKey,
    actionType: "calendar_hold_batch",
    payload: { holds: [{ title: event.title, start: event.startsAt.toISOString(), end: event.endsAt.toISOString(), timeZone: event.timezone }] }
  });
  const harness = fakeHarness({ approval, event, recommendation });
  event.title = "Changed show";
  const result = await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(result.status, "failed");
  assert.equal(harness.providerCalls.calendar, 0);
  assert.equal(recommendation.outcome, "blocked");
  assert.equal(recommendation.outcomeReason, "approval_failed");
});

test("event logistics rejects a type change before provider work", async () => {
  const event = {
    id: "event-1", artistId: "artist-1", opportunityId: null, type: "gig", title: "Friday show", status: "confirmed",
    startsAt: new Date("2027-01-02T01:00:00.000Z"), endsAt: new Date("2027-01-02T03:00:00.000Z"), timezone: "America/Chicago",
    calendarEventId: null, driveFolderUrl: null, updatedAt: new Date()
  };
  const approval = approvalRow({
    status: "approved", eventId: event.id,
    sourceKey: logisticsMod.eventLogisticsApprovalSourceKey(event.id, logisticsMod.eventLogisticsFingerprint(event), "calendar", 1),
    actionType: "calendar_hold_batch",
    payload: { holds: [{ title: event.title, start: event.startsAt.toISOString(), end: event.endsAt.toISOString(), timeZone: event.timezone }] }
  });
  const harness = fakeHarness({ approval, event });
  event.type = "rehearsal";
  const result = await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(result.status, "failed");
  assert.equal(harness.providerCalls.calendar, 0);
});

function approvedCalendarRequest() {
  const event = {
    id: "event-1", artistId: "artist-1", opportunityId: null, type: "gig", title: "Friday show", status: "confirmed",
    startsAt: new Date("2027-01-02T01:00:00.000Z"), endsAt: new Date("2027-01-02T03:00:00.000Z"), timezone: "America/Chicago",
    calendarEventId: null, driveFolderUrl: null, updatedAt: new Date()
  };
  const sourceKey = logisticsMod.eventLogisticsApprovalSourceKey(event.id, logisticsMod.eventLogisticsFingerprint(event), "calendar", 1);
  const approval = approvalRow({
    status: "approved", eventId: event.id, sourceKey, actionType: "calendar_hold_batch",
    payload: { holds: [{ title: event.title, start: event.startsAt.toISOString(), end: event.endsAt.toISOString(), timeZone: event.timezone }] }
  });
  return { approval, event };
}

for (const [name, calendar] of [
  ["no Google connection", { mode: "mock" }],
  ["only a shared Google account", { mode: "real" }],
  ["a band grant without Calendar access", { mode: "mock", source: "band" }]
]) {
  test(`calendar approval with ${name} stays approved and unclaimed`, async () => {
    const { approval, event } = approvedCalendarRequest();
    const harness = fakeHarness({ approval, event, calendar });
    const result = await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid").catch(error => error);

    assert.deepEqual([approval.status, approval.executionState], ["approved", "none"]);
    assert.equal(approval.executionAttemptedAt, null);
    assert.equal(approval.executionClaimId, null);
    assert.equal(approval.payload.executionResult, undefined);
    assert.equal(event.calendarEventId, null);
    assert.equal(harness.providerCalls.calendar, 0);
    assert.deepEqual(harness.notifications, []);
    assert.equal(result.getStatus(), 400);
    assert.match(result.message, /No Google Calendar is connected/);
  });
}

test("successful event logistics persists provider result and event link together", async () => {
  const { approval, event } = approvedCalendarRequest();
  const harness = fakeHarness({ approval, event });
  const result = await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(result.status, "executed");
  assert.equal(event.calendarEventId, "calendar-1");
  assert.equal(result.payload.executionResult.holds[0].eventId, "calendar-1");
  assert.equal(harness.providerCalls.calendar, 1);
});

test("a replacement approval may replace only the exact link created by a reviewed simulation", async () => {
  const event = {
    id: "event-1", artistId: "artist-1", opportunityId: null, type: "gig", title: "Friday show", status: "confirmed",
    startsAt: new Date("2027-01-02T01:00:00.000Z"), endsAt: new Date("2027-01-02T03:00:00.000Z"), timezone: "America/Chicago",
    calendarEventId: "mock-cal-1", driveFolderUrl: null, updatedAt: new Date()
  };
  const fingerprint = logisticsMod.eventLogisticsFingerprint(event);
  const approval = approvalRow({
    status: "approved", eventId: event.id,
    sourceKey: logisticsMod.eventLogisticsApprovalSourceKey(event.id, fingerprint, "calendar", 2),
    actionType: "calendar_hold_batch",
    payload: { holds: [{ title: event.title, start: event.startsAt.toISOString(), end: event.endsAt.toISOString(), timeZone: event.timezone, kind: "confirmed" }] }
  });
  const priorSimulation = approvalRow({
    id: "approval-simulation", status: "executed", eventId: event.id,
    sourceKey: logisticsMod.eventLogisticsApprovalSourceKey(event.id, fingerprint, "calendar", 1),
    actionType: "calendar_hold_batch",
    payload: { executionResult: { calendarMode: "mock", holds: [{ eventId: "mock-cal-1" }] } }
  });
  const harness = fakeHarness({ approval, event });
  harness.approvals.set(priorSimulation.id, priorSimulation);
  const result = await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(result.status, "executed");
  assert.equal(event.calendarEventId, "calendar-1");
  assert.equal(harness.providerCalls.calendar, 1);
});

test("calendar and Drive executions can finalize concurrently without conflicting on provider-only event fields", async () => {
  const event = {
    id: "event-1", artistId: "artist-1", opportunityId: null, type: "gig", title: "Friday show", status: "confirmed",
    startsAt: new Date("2027-01-02T01:00:00.000Z"), endsAt: new Date("2027-01-02T03:00:00.000Z"), timezone: "America/Chicago",
    calendarEventId: null, driveFolderUrl: null, updatedAt: new Date()
  };
  const fingerprint = logisticsMod.eventLogisticsFingerprint(event);
  const calendarApproval = approvalRow({
    status: "approved", eventId: event.id,
    sourceKey: logisticsMod.eventLogisticsApprovalSourceKey(event.id, fingerprint, "calendar", 1),
    actionType: "calendar_hold_batch",
    payload: { holds: [{ title: event.title, start: event.startsAt.toISOString(), end: event.endsAt.toISOString(), timeZone: event.timezone }] }
  });
  const driveApproval = approvalRow({
    id: "approval-2", status: "approved", eventId: event.id,
    sourceKey: logisticsMod.eventLogisticsApprovalSourceKey(event.id, fingerprint, "drive", 1),
    actionType: "drive_ensure_folder",
    payload: { folderName: "2027-01-01 Friday show" }
  });
  const harness = fakeHarness({ approval: calendarApproval, event });
  harness.approvals.set(driveApproval.id, driveApproval);
  const [calendarResult, driveResult] = await Promise.all([
    harness.service.executeApproved("artist-1", calendarApproval.id, "owner@test.invalid"),
    harness.service.executeApproved("artist-1", driveApproval.id, "owner@test.invalid")
  ]);
  assert.equal(calendarResult.status, "executed");
  assert.equal(driveResult.status, "executed");
  assert.equal(event.calendarEventId, "calendar-1");
  assert.equal(event.driveFolderUrl, "https://drive.test/folder-1");
  assert.deepEqual(harness.providerCalls, { calendar: 1, drive: 1 });
});

test("marks linked managerRecommendation as blocked (approval_simulated) when social_post_batch executes in mock mode", async () => {
  const recommendation = recommendationRow({
    outcome: "accepted",
    outcomeReason: "approval_prepared"
  });
  const approval = approvalRow({
    status: "approved",
    actionType: "social_post_batch",
    managerRecommendationId: recommendation.id,
    payload: { postId: "post-1", targets: [{ targetId: "target-1" }] }
  });
  const harness = fakeHarness({
    approval,
    recommendation,
    social: {
      previewApproved: () => ({ wouldPublish: [], socialMode: "mock" }),
      executeApproved: async () => ({
        approvalStatus: "executed",
        executionResult: {
          at: new Date().toISOString(),
          socialMode: "mock",
          results: [{ platform: "facebook", deliveryState: "simulated" }]
        }
      })
    }
  });

  const result = await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid", {
    actorOperatorId: "owner-1"
  });

  assert.equal(result.status, "executed");
  assert.equal(recommendation.outcome, "blocked");
  assert.equal(recommendation.outcomeReason, "approval_simulated");
  assert.notEqual(recommendation.outcome, "completed");
});

test("an audit failure after event finalization never reverses executed provider work", async () => {
  const event = {
    id: "event-1", artistId: "artist-1", opportunityId: null, type: "gig", title: "Friday show", status: "confirmed",
    startsAt: new Date("2027-01-02T01:00:00.000Z"), endsAt: new Date("2027-01-02T03:00:00.000Z"), timezone: "America/Chicago",
    calendarEventId: null, driveFolderUrl: null, updatedAt: new Date()
  };
  const recommendation = recommendationRow({ outcome: "accepted", outcomeReason: "approval_prepared" });
  const approval = approvalRow({
    status: "approved", eventId: event.id, managerRecommendationId: recommendation.id,
    sourceKey: logisticsMod.eventLogisticsApprovalSourceKey(event.id, logisticsMod.eventLogisticsFingerprint(event), "calendar", 1),
    actionType: "calendar_hold_batch",
    payload: { holds: [{ title: event.title, start: event.startsAt.toISOString(), end: event.endsAt.toISOString(), timeZone: event.timezone }] }
  });
  const harness = fakeHarness({ approval, event, recommendation, failSuccessAudit: true });
  const result = await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(result.status, "executed");
  assert.equal(event.calendarEventId, "calendar-1");
  assert.equal(recommendation.outcome, "blocked");
  assert.equal(recommendation.outcomeReason, "approval_simulated");
  assert.equal(harness.providerCalls.calendar, 1);
  assert.ok(harness.auditEvents.some((row) => row.action === "approval.execution.started"));
  assert.ok(harness.auditEvents.some((row) => row.action === "event.calendar_linked"));
  assert.equal(harness.notifications.some((row) => row.event === "failed"), false);
});

const contactPayload = (overrides = {}) => ({
  bookingReplyId: "reply-1", prospectId: "prospect-1", venueId: null, email: "talent@example-hall.test", fullName: null,
  reason: "Their reply said this address handles booking.", ...overrides
});

test("an approved new venue contact is added and becomes the prospect's pitch contact; nothing is sent", async () => {
  const contactRows = [];
  const prospectRows = [{ id: "prospect-1", artistId: "artist-1", venueId: "venue-1", contactId: "old-contact" }];
  const approval = approvalRow({ status: "approved", actionType: "venue_contact_add", payload: contactPayload() });
  const harness = fakeHarness({ approval, contactRows, prospectRows });
  const result = await harness.service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(result.status, "executed");
  assert.equal(contactRows.length, 1);
  assert.equal(contactRows[0].email, "talent@example-hall.test");
  assert.equal(contactRows[0].fullName, "talent@example-hall.test");
  assert.equal(contactRows[0].venueId, "venue-1");
  assert.equal(prospectRows[0].contactId, contactRows[0].id);
  assert.equal(result.payload.executionResult.created, true);
  assert.equal(result.payload.executionResult.prospectUpdated, true);
  assert.ok(harness.auditEvents.some((row) => row.action === "venue_contact.added_from_reply"));
  assert.equal(harness.providerCalls.calendar + harness.providerCalls.drive, 0);
});

test("an existing contact with that address is reused, not duplicated", async () => {
  const contactRows = [{ id: "contact-7", artistId: "artist-1", email: "Talent@Example-Hall.test" }];
  const prospectRows = [{ id: "prospect-1", artistId: "artist-1", venueId: null, contactId: null }];
  const approval = approvalRow({ status: "approved", actionType: "venue_contact_add", payload: contactPayload() });
  const result = await fakeHarness({ approval, contactRows, prospectRows }).service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(result.status, "executed");
  assert.equal(contactRows.length, 1);
  assert.equal(prospectRows[0].contactId, "contact-7");
  assert.equal(result.payload.executionResult.created, false);
});

test("a blocked address fails the run and adds nothing; a pending one cannot run at all", async () => {
  const contactRows = [];
  const prospectRows = [{ id: "prospect-1", artistId: "artist-1", venueId: null, contactId: "old-contact" }];
  const approval = approvalRow({ status: "approved", actionType: "venue_contact_add", payload: contactPayload() });
  const blocked = await fakeHarness({ approval, contactRows, prospectRows, optOutRows: [{ artistId: "artist-1", kind: "domain", value: "example-hall.test" }] })
    .service.executeApproved("artist-1", approval.id, "owner@test.invalid");
  assert.equal(blocked.status, "failed");
  assert.match(blocked.payload.executionError, /do-not-contact/);
  assert.equal(contactRows.length, 0);
  assert.equal(prospectRows[0].contactId, "old-contact");
  const pending = approvalRow({ status: "pending", actionType: "venue_contact_add", payload: contactPayload() });
  await assert.rejects(fakeHarness({ approval: pending, contactRows, prospectRows }).service.executeApproved("artist-1", pending.id, "owner@test.invalid"));
  assert.equal(contactRows.length, 0);
});

test("a reply no longer offering terms cannot execute a stale confirmation", async () => {
  for (const intent of ["decline", "unknown", "out_of_office", "needs_info", null]) {
    const opportunity = { id: "opp-1", artistId: "artist-1", stage: "hold", title: "Example Hall",
      targetDate: new Date("2027-04-02T12:00:00Z"), venueId: null };
    const reply = { id: "reply-1", artistId: "artist-1", opportunityId: opportunity.id, termsAppliedAt: new Date(), intent };
    const approval = approvalRow({
      status: "approved", actionType: "booking_reply_confirm", opportunityId: opportunity.id,
      payload: { replyId: reply.id, opportunityId: opportunity.id }
    });
    const harness = fakeHarness({ approval, opportunity, reply });
    const result = await harness.service.executeApproved("artist-1", approval.id, "owner@example.test");
    assert.equal(result.status, "failed", intent);
    assert.match(result.payload.executionError, /Review this reply/);
    assert.equal(harness.events.size, 0);
    assert.equal(harness.opportunities.get(opportunity.id).stage, "hold");
  }
});


test("a subsequent decline prevents executing an approval on a previously valid reply", async () => {
  const opportunity = { id: "opp-1", artistId: "artist-1", stage: "hold", title: "Example Hall",
    targetDate: new Date("2027-04-02T12:00:00Z"), venueId: null };
  const reply = { id: "reply-1", artistId: "artist-1", opportunityId: opportunity.id, termsAppliedAt: new Date(),
    intent: "offer", receivedAt: new Date("2027-01-04") };
  const approval = approvalRow({ status: "approved", actionType: "booking_reply_confirm", opportunityId: opportunity.id,
    payload: { replyId: reply.id, opportunityId: opportunity.id } });
  const laterReply = { ...reply, id: "reply-2", intent: "decline", receivedAt: new Date("2027-01-06") };
  const harness = fakeHarness({ approval, opportunity, reply, laterReply });
  const result = await harness.service.executeApproved("artist-1", approval.id, "owner@example.test");
  assert.equal(result.status, "failed");
  assert.match(result.payload.executionError, /latest replies/);
  assert.equal(harness.events.size, 0);
  assert.equal(harness.opportunities.get(opportunity.id).stage, "hold");
});
