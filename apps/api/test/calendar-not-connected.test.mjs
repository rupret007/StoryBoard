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
const [{ AdapterRegistryResolver }, approvalsMod, logisticsMod] = await Promise.all([
  load("integrations/adapter-registry.resolver.js"),
  load("approvals/approvals.service.js"),
  load("operations/event-logistics.js")
]);

/** A band with a confirmed show and its approved "Add to Google Calendar" request. */
function calendarHarness({
  googleConnected, calendarScope = true, shared = false, disconnectOnClaim = false, connectAfterLookup = false
}) {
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
  const providerCalls = [];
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
      if (disconnectOnClaim && data.executionClaimId) googleConnected = false;
      Object.assign(approval, data, { updatedAt: new Date() });
      return { count: 1 };
    },
    update: async ({ data }) => Object.assign(approval, data, { updatedAt: new Date() })
  };
  const client = {
    integrationConnection: {
      findUnique: async ({ where }) => {
        assert.equal(where.artistId_provider.artistId, event.artistId);
        return googleConnected ? {
          status: "active", updatedAt: new Date(), encryptedSecrets: { blob: "fixture" },
          scopes: calendarScope ? ["https://www.googleapis.com/auth/calendar.events"] : []
        } : null;
      }
    },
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
  const resolver = new AdapterRegistryResolver(
    { get: (key) => ({
      GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret",
      GOOGLE_OAUTH_REFRESH_TOKEN: shared ? "shared-fixture" : undefined
    })[key] },
    { client },
    { configured: () => true, decryptJson: () => ({ refreshToken: "band-fixture" }) }
  );
  // Resolve the actual Google source and scopes, replacing only the external write.
  const resolve = resolver.resolveForArtist.bind(resolver);
  resolver.resolveForArtist = async (artistId) => {
    const registry = await resolve(artistId);
    const token = registry.calendar.refreshToken;
    const expected = googleConnected ? (calendarScope ? "band-fixture" : undefined) : (shared ? "shared-fixture" : undefined);
    assert.equal(token, expected, "Calendar must use only the credential allowed by the grant");
    const source = token === "band-fixture" ? "band" : token === "shared-fixture" ? "shared" : "mock";
    if (connectAfterLookup) googleConnected = true;
    return {
      ...registry,
      calendar: {
        mode: registry.calendar.mode,
        proposeHold: async () => {
          providerCalls.push(source);
          return { eventId: source + "-event", htmlLink: null };
        }
      }
    };
  };
  const service = new approvalsMod.ApprovalsService(
    { client },
    { log: async (input) => (auditEvents.push(input), input) },
    resolver,
    { enqueueApprovalNotify: async () => undefined }
  );
  return { service: Object.assign(Object.create(service), reviewed(service, "operator-1")), approval, event, auditEvents, providerCalls };
}

test("carrying out Add to Google Calendar with no Google connection adds nothing and stays in Approvals", async () => {
  const harness = calendarHarness({ googleConnected: false });

  await assert.rejects(
    async () => {
      const result = await harness.service.executeApproved("artist-1", "approval-1", "owner@test.invalid");
      assert.fail(`Disconnected calendar returned ${result.status} / ${result.executionState}`);
    },
    (error) => error.getStatus?.() === 400 &&
      /No Google Calendar is connected/.test(error.message) &&
      /private calendar link on Shows/.test(error.message)
  );

  assert.deepEqual(harness.providerCalls, [], "no calendar provider call");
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
  assert.deepEqual(harness.providerCalls, ["band"]);
  assert.equal(harness.event.calendarEventId, "band-event");
  assert.equal(result.payload.executionResult.calendarMode, "real");
});

for (const shared of [false, true]) {
  test(`disconnect during the claim never redirects a calendar write to the ${shared ? "shared" : "mock"} fallback`, async () => {
    const harness = calendarHarness({ googleConnected: true, shared, disconnectOnClaim: true });
    const result = await harness.service.executeApproved("artist-1", "approval-1", "owner@test.invalid");

    assert.deepEqual(harness.providerCalls, ["band"]);
    assert.equal(harness.event.calendarEventId, "band-event");
    assert.equal(result.payload.executionResult.calendarMode, "real");
  });
}

for (const [scenario, options] of [
  ["a band grant without Calendar permission", { googleConnected: true, calendarScope: false }],
  ["a band grant without Calendar permission even with a shared token", { googleConnected: true, calendarScope: false, shared: true }],
  ["a shared calendar without a band grant", { googleConnected: false, shared: true }],
  ["a shared calendar resolved just before the band connects", { googleConnected: false, shared: true, connectAfterLookup: true }]
]) {
  test(`refuse ${scenario} before claiming the request`, async () => {
    const harness = calendarHarness(options);
    await assert.rejects(
      harness.service.executeApproved("artist-1", "approval-1", "owner@test.invalid"),
      /No Google Calendar is connected/
    );
    assert.deepEqual(harness.providerCalls, []);
    assert.equal(harness.approval.executionClaimId, null);
    assert.equal(harness.approval.status, "approved");
    assert.equal(harness.event.calendarEventId, null);
  });
}
