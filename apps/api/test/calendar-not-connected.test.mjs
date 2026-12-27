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

/** A band with a confirmed show and its approved "Add to Google Calendar" request. */
function calendarHarness({ googleConnected }) {
  const event = {
    id: "event-1", artistId: "artist-1", opportunityId: null, type: "gig", title: "Friday show", status: "confirmed",
    startsAt: new Date("2027-01-02T01:00:00.000Z"), endsAt: new Date("2027-01-02T03:00:00.000Z"), timezone: "America/Chicago",
    calendarEventId: null, driveFolderUrl: null, updatedAt: new Date()
  };
  const approval = boundFixture({
    id: "approval-1", artistId: "artist-1", opportunityId: null, eventId: event.id, managerRecommendationId: null,
    sourceKey: logisticsMod.eventLogisticsApprovalSourceKey(event.id, logisticsMod.eventLogisticsFingerprint(event), "calendar", 1),
    title: "Add to Google Calendar", status: "approved", actionType: "calendar_hold_batch",
    payload: { holds: [{ title: event.title, start: event.startsAt.toISOString(), end: event.endsAt.toISOString(), timeZone: event.timezone, kind: "confirmed" }] },
    proposedBy: "owner@test.invalid", approvedBy: "owner@test.invalid", approvedAt: new Date(),
    executionAttemptedAt: null, reconciliations: [], createdAt: new Date(), updatedAt: new Date()
  });
  const auditEvents = [];
  const providerCalls = { calendar: 0 };
  const matches = (row, where = {}) => {
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.artistId !== undefined && row.artistId !== where.artistId) return false;
    if (where.status !== undefined && row.status !== where.status) return false;
    return true;
  };
  const approvalDelegate = {
    findFirst: async ({ where }) => (matches(approval, where) ? approval : null),
    findUniqueOrThrow: async () => approval,
    updateMany: async ({ where, data }) => {
      if (!matches(approval, where)) return { count: 0 };
      Object.assign(approval, data, { updatedAt: new Date() });
      return { count: 1 };
    },
    update: async ({ data }) => Object.assign(approval, data, { updatedAt: new Date() })
  };
  const client = {
    artistMembership: { findUnique: async () => ({ role: "owner" }) },
    ...decisionFixture(approvalDelegate.findFirst),
    approvalRequest: approvalDelegate,
    auditEvent: { create: async ({ data }) => (auditEvents.push(data), data) },
    bandEvent: {
      findFirst: async ({ where }) => (matches(event, where) ? event : null),
      updateMany: async ({ where, data }) => {
        if (!matches(event, where)) return { count: 0 };
        Object.assign(event, data);
        return { count: 1 };
      }
    },
    $transaction: async (callback) => callback(client)
  };
  const adapters = {
    gmail: { mode: "mock", draftMessage: async () => { throw new Error("unused"); }, sendMessage: async () => { throw new Error("unused"); } },
    calendar: {
      mode: googleConnected ? "real" : "mock",
      proposeHold: async () => (providerCalls.calendar += 1, { eventId: "calendar-1", htmlLink: "https://calendar.test/1" })
    },
    drive: { mode: "mock", ensureStoryboardFolder: async () => { throw new Error("unused"); } }
  };
  const service = new approvalsMod.ApprovalsService(
    { client },
    { log: async (input) => (auditEvents.push(input), input) },
    { resolveForArtist: async () => adapters, artistHasGoogleConnection: async () => googleConnected },
    { enqueueApprovalNotify: async () => undefined }
  );
  return { service: Object.assign(Object.create(service), reviewed(service, "operator-1")), approval, event, auditEvents, providerCalls };
}

test("carrying out Add to Google Calendar with no Google connection adds nothing and stays in Approvals", async () => {
  const harness = calendarHarness({ googleConnected: false });

  await assert.rejects(
    () => harness.service.executeApproved("artist-1", "approval-1", "owner@test.invalid"),
    (error) => error.getStatus() === 400 &&
      /No Google Calendar is connected/.test(error.message) &&
      /private calendar link on Shows/.test(error.message)
  );

  assert.equal(harness.providerCalls.calendar, 0, "no calendar provider call");
  assert.equal(harness.approval.status, "approved", "the request stays approved and ready to carry out");
  assert.equal(harness.approval.executionState, "none");
  assert.equal(harness.approval.executionClaimId, null);
  assert.equal(harness.approval.executionAttemptedAt, null);
  assert.equal(harness.approval.payload.executionResult, undefined, "nothing is recorded as done");
  assert.equal(harness.event.calendarEventId, null, "the show is not linked to a calendar event");
  assert.deepEqual(harness.auditEvents.map((entry) => entry.action), [], "nothing is recorded as confirmed");
});

test("carrying out Add to Google Calendar with a connected Google calendar still links the show", async () => {
  const harness = calendarHarness({ googleConnected: true });

  const result = await harness.service.executeApproved("artist-1", "approval-1", "owner@test.invalid");

  assert.equal(result.status, "executed");
  assert.equal(harness.providerCalls.calendar, 1);
  assert.equal(harness.event.calendarEventId, "calendar-1");
  assert.equal(result.payload.executionResult.calendarMode, "real");
});
