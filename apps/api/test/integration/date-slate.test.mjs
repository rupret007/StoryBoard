import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const load = async (file) => {
  const module = await import(`../../dist/${file}.js`);
  return module.default ?? module;
};
const [{ createPrismaClient }, { AuditService }, { ApprovalsService }, { DateSlateService }, { DateSlateController }, { MembershipService }, { RolePolicyService }] =
  await Promise.all([
    load("lib/prisma"), load("audit/audit.service"), load("approvals/approvals.service"), load("booking/date-slate.service"),
    load("booking/date-slate.controller"), load("auth/membership.service"), load("auth/role-policy.service")
  ]);
const client = createPrismaClient();
const prisma = { client };
const providerWork = [];
const approvals = new ApprovalsService(prisma, new AuditService(prisma), {
  resolveForArtist: async () => {
    providerWork.push("adapter");
    throw new Error("A hold request cannot reach a provider");
  }
}, { enqueueApprovalNotify: async () => {} });
const slates = new DateSlateService(prisma, approvals);
const controller = new DateSlateController(slates, new MembershipService(prisma), new RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

// Friday Dec 4, 2026, noon in Chicago.
const now = new Date("2026-12-04T18:00:00.000Z");
const status = (error) => error?.getStatus?.();

async function band(label) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-slate-${label}-${suffix}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const operator = async (role) => {
    const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.test` } });
    created.operators.push(row.id);
    await client.artistMembership.create({ data: { artistId: artist.id, operatorId: row.id, role } });
    return { id: row.id, email: row.email, name: null };
  };
  return { artistId: artist.id, owner: await operator("owner"), viewer: await operator("viewer") };
}

test("best dates rank this band's venues on its open nights, explain each one, and stage only a pending hold request", async () => {
  const { artistId, owner, viewer } = await band("main");
  const other = await band("other");
  await client.bandBookingRules.create({ data: { artistId, maxDriveMinutes: 90 } });
  const hall = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Example City", region: "TX", fitScore: 80, driveMinutesFromBase: 30 } });
  const room = await client.venue.create({ data: { artistId, name: "Example Room", city: "Example City", region: "TX", fitScore: 60, driveMinutesFromBase: 60, programmingMonths: [12] } });
  const far = await client.venue.create({ data: { artistId, name: "Example Far Club", city: "Example Far City", region: "TX", fitScore: 95, driveMinutesFromBase: 200 } });
  await client.venue.create({ data: { artistId, name: "Example Closed Door", city: "Example City", region: "TX", fitScore: 100, doNotContact: true, doNotContactReason: "Asked us to stop" } });
  const talking = await client.venue.create({ data: { artistId, name: "Example Talking Room", city: "Example City", region: "TX" } });
  await client.bookingOpportunity.create({ data: { artistId, venueId: talking.id, title: "Talks", stage: "conversation" } });
  await client.venue.create({ data: { artistId: other.artistId, name: "Other Band Room", city: "Example City", region: "TX", fitScore: 100, driveMinutesFromBase: 5 } });
  const sam = await client.bandMember.create({ data: { artistId, name: "Sam" } });
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: sam.id, startsOn: new Date("2026-12-11T00:00:00Z"), endsOn: new Date("2026-12-11T00:00:00Z"), note: "Private reason" } });
  await client.bookingOpportunity.create({ data: { artistId, venueId: room.id, title: "Example hold", stage: "hold", targetDate: new Date("2026-12-12T00:00:00Z") } });
  // The hold puts Example Room in progress, so only Example Hall ranks.
  const otherMember = await client.bandMember.create({ data: { artistId: other.artistId, name: "Other Drummer" } });
  await client.memberUnavailability.create({ data: { artistId: other.artistId, bandMemberId: otherMember.id, startsOn: new Date("2026-12-05T00:00:00Z"), endsOn: new Date("2026-12-05T00:00:00Z") } });

  const slate = await slates.slate(artistId, 2, now);
  assert.deepEqual(slate.entries.map((row) => [row.date, row.venueId]), [["2026-12-05", hall.id], ["2026-12-18", hall.id]]);
  assert.equal(slate.entries[0].reason, "Your rating 80/100, 30 min drive");
  const sorted = (rows) => rows.map((row) => JSON.stringify(row)).sort();
  assert.deepEqual(sorted(slate.excluded.map((row) => [row.kind, row.date, row.venueName, row.reason])), sorted([
    ["over_drive", null, "Example Far Club", "200 min drive; your limit is 90"],
    ["in_progress", null, "Example Room", "Already in progress (hold)"],
    ["in_progress", null, "Example Talking Room", "Already in progress (conversation)"],
    ["member_conflict", "2026-12-11", null, "Sam away"],
    ["taken", "2026-12-12", null, "Already held"]
  ]));
  assert.equal(slate.counts.hiddenDoNotContact, 1);
  const text = JSON.stringify(slate);
  for (const hidden of ["Closed Door", "Asked us to stop", "Other Band Room", "Other Drummer", "Private reason", "@example.test"]) {
    assert.equal(text.includes(hidden), false, `${hidden} never appears`);
  }
  assert.deepEqual(bookingCopyLintViolations(text), []);

  assert.ok(Array.isArray((await controller.slate({}, viewer, {}, artistId)).entries), "any band role reads");
  await assert.rejects(controller.slate({}, viewer, {}, other.artistId), (error) => status(error) === 403);
  await assert.rejects(controller.stage({ venueId: hall.id, date: "2026-12-05" }, viewer, {}, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.stage({ venueId: hall.id, date: "2026-12-05" }, other.owner, {}, artistId), (error) => status(error) === 403);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "reading stages nothing");

  const opportunitiesBefore = await client.bookingOpportunity.count({ where: { artistId } });
  const ownerActor = { actorLabel: owner.email, actorOperatorId: owner.id };
  const staged = await slates.stage(artistId, hall.id, "2026-12-05", ownerActor, now);
  assert.equal(staged.reused, false);
  const again = await slates.stage(artistId, hall.id, "2026-12-05", ownerActor, now);
  assert.deepEqual(again, { ...staged, reused: true }, "a second tap reuses the waiting request");
  const row = await client.approvalRequest.findUniqueOrThrow({ where: { id: staged.approvalId } });
  assert.equal(row.artistId, artistId);
  assert.equal(row.actionType, "booking_hold_request");
  assert.equal(row.status, "pending");
  assert.equal(row.title, "Hold request · Sat, Dec 5 · Example Hall");
  assert.equal(row.payload.holdPlaced, false);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: row.id, action: "approval.created" } }), 1);
  assert.equal(await client.bookingOpportunity.count({ where: { artistId } }), opportunitiesBefore, "no booking or hold was placed");
  assert.equal(await client.bookingOpportunity.count({ where: { artistId, stage: "hold", venueId: hall.id } }), 0);

  await assert.rejects(approvals.approve(artistId, row.id, owner.email, owner.id, { send: true }), /Only a pending campaign pitch/);
  await approvals.approve(artistId, row.id, owner.email, owner.id);
  await assert.rejects(approvals.executeApproved(artistId, row.id, owner.email, { actorOperatorId: owner.id }), /Execution not enabled/);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: row.id } })).status, "approved");
  assert.equal(await client.bookingOpportunity.count({ where: { artistId, stage: "hold", venueId: hall.id } }), 0, "approving places no hold");
  assert.deepEqual(providerWork, [], "no provider was reached");
  await assert.rejects(slates.stage(artistId, hall.id, "2026-12-05", { actorLabel: owner.email, actorOperatorId: owner.id }, now), /already decided in Approvals/);

  // Facts changed after the page loaded: staging re-checks and refuses.
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: sam.id, startsOn: new Date("2026-12-18T00:00:00Z"), endsOn: new Date("2026-12-18T00:00:00Z") } });
  await assert.rejects(slates.stage(artistId, hall.id, "2026-12-18", { actorLabel: owner.email, actorOperatorId: owner.id }, now), /Sam away\. Nothing was staged\./);
  await assert.rejects(slates.stage(artistId, far.id, "2026-12-05", { actorLabel: owner.email, actorOperatorId: owner.id }, now), /200 min drive/);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
  assert.equal(await client.approvalRequest.count({ where: { artistId: other.artistId } }), 0);
});
