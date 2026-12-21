import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { bookingCopyLintViolations, dateSlateLabel, dateSlateNights } from "@storyboard/shared";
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
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

// Approving re-checks with the real clock, so the nights are the next two weekends from today in Chicago.
const now = new Date();
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
const [first, second, third, fourth] = dateSlateNights(today, 2, [5, 6]);
const day = (date) => new Date(`${date}T00:00:00Z`);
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
  const owner = await operator("owner");
  return { artistId: artist.id, owner, viewer: await operator("viewer"), actor: { actorLabel: owner.email, actorOperatorId: owner.id } };
}

test("best dates rank this band's venues on its open nights, explain each one, and stage only a pending hold request", async () => {
  const { artistId, owner, viewer, actor } = await band("main");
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
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: sam.id, startsOn: day(second), endsOn: day(second), note: "Private reason" } });
  // The hold puts Example Room in progress, so only Example Hall ranks.
  await client.bookingOpportunity.create({ data: { artistId, venueId: room.id, title: "Example hold", stage: "hold", targetDate: day(third) } });
  const otherMember = await client.bandMember.create({ data: { artistId: other.artistId, name: "Other Drummer" } });
  await client.memberUnavailability.create({ data: { artistId: other.artistId, bandMemberId: otherMember.id, startsOn: day(first), endsOn: day(first) } });

  const slate = await slates.slate(artistId, 2, now);
  assert.deepEqual(slate.entries.map((row) => [row.date, row.venueId]), [[first, hall.id], [fourth, hall.id]]);
  assert.equal(slate.entries[0].reason, "Your rating 80/100, 30 min drive");
  const sorted = (rows) => rows.map((row) => JSON.stringify(row)).sort();
  assert.deepEqual(sorted(slate.excluded.map((row) => [row.kind, row.date, row.venueName, row.reason])), sorted([
    ["over_drive", null, "Example Far Club", "200 min drive; your limit is 90"],
    ["in_progress", null, "Example Room", "Already in progress (On hold)"],
    ["in_progress", null, "Example Talking Room", "Already in progress (Talking)"],
    ["member_conflict", second, null, "Sam away"],
    ["taken", third, null, "Already held"]
  ]));
  assert.equal(slate.counts.hiddenDoNotContact, 1);
  const text = JSON.stringify(slate);
  for (const hidden of ["Closed Door", "Asked us to stop", "Other Band Room", "Other Drummer", "Private reason", "@example.test"]) {
    assert.equal(text.includes(hidden), false, `${hidden} never appears`);
  }
  assert.deepEqual(bookingCopyLintViolations(text), []);

  assert.ok(Array.isArray((await controller.slate({}, viewer, {}, artistId)).entries), "any band role reads");
  await assert.rejects(controller.slate({}, viewer, {}, other.artistId), (error) => status(error) === 403);
  await assert.rejects(controller.stage({ venueId: hall.id, date: first }, viewer, {}, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.stage({ venueId: hall.id, date: first }, other.owner, {}, artistId), (error) => status(error) === 403);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "reading stages nothing");

  const opportunitiesBefore = await client.bookingOpportunity.count({ where: { artistId } });
  const staged = await slates.stage(artistId, hall.id, first, actor, now);
  assert.equal(staged.reused, false);
  const again = await slates.stage(artistId, hall.id, first, actor, now);
  assert.deepEqual(again, { ...staged, reused: true }, "a second tap reuses the waiting request");
  const row = await client.approvalRequest.findUniqueOrThrow({ where: { id: staged.approvalId } });
  assert.equal(row.artistId, artistId);
  assert.equal(row.actionType, "booking_hold_request");
  assert.equal(row.status, "pending");
  assert.equal(row.title, `Hold request · ${dateSlateLabel(first)} · Example Hall`);
  assert.equal(row.payload.holdPlaced, false);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: row.id, action: "approval.created" } }), 1);
  assert.equal(await client.bookingOpportunity.count({ where: { artistId } }), opportunitiesBefore, "no booking or hold was placed");
  assert.equal(await client.bookingOpportunity.count({ where: { artistId, stage: "hold", venueId: hall.id } }), 0);

  await assert.rejects(afterReview(approvals).approve(artistId, row.id, owner.email, owner.id, { send: true }), /Only a pending campaign pitch/);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: row.id } })).status, "pending", "a refused send changes nothing");
  await afterReview(approvals).approve(artistId, row.id, owner.email, owner.id);
  await assert.rejects(afterReview(approvals).executeApproved(artistId, row.id, owner.email, { actorOperatorId: owner.id }), /Execution not enabled/);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: row.id } })).status, "approved");
  assert.equal(await client.bookingOpportunity.count({ where: { artistId, stage: "hold", venueId: hall.id } }), 0, "approving places no hold");
  assert.deepEqual(providerWork, [], "no provider was reached");
  await assert.rejects(slates.stage(artistId, hall.id, first, actor, now), (error) =>
    status(error) === 409 && error.message === "A hold request for this venue and night was already approved in Approvals.");

  // Facts changed after the page loaded: staging re-checks and refuses.
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: sam.id, startsOn: day(fourth), endsOn: day(fourth) } });
  await assert.rejects(slates.stage(artistId, hall.id, fourth, actor, now), /Sam away\. Nothing was staged\./);
  await assert.rejects(slates.stage(artistId, far.id, first, actor, now), /200 min drive/);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
  assert.equal(await client.approvalRequest.count({ where: { artistId: other.artistId } }), 0);
});

test("approving re-checks the night and the venue: a stale request is closed as expired, and a past no never blocks asking again", async () => {
  const { artistId, owner, actor } = await band("stale");
  await client.bandBookingRules.create({ data: { artistId, maxDriveMinutes: 90 } });
  const hall = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Example City", region: "TX", fitScore: 80, driveMinutesFromBase: 30 } });
  const booker = await client.contact.create({ data: { artistId, venueId: hall.id, fullName: "Example Booker", email: "Booker@Example-Hall.test" } });
  const sam = await client.bandMember.create({ data: { artistId, name: "Sam" } });

  // A member becomes busy after staging.
  const busy = await slates.stage(artistId, hall.id, first, actor, now);
  const away = await client.memberUnavailability.create({ data: { artistId, bandMemberId: sam.id, startsOn: day(first), endsOn: day(first) } });
  await assert.rejects(afterReview(approvals).approve(artistId, busy.approvalId, owner.email, owner.id), (error) =>
    status(error) === 409 && error.message === "Sam away. This hold request is out of date, so it was closed and nothing was approved. Ask again from Best dates if the night opens up.");
  const expired = await client.approvalRequest.findUniqueOrThrow({ where: { id: busy.approvalId } });
  assert.equal(expired.status, "expired");
  assert.equal(expired.payload.staleReason, "Sam away");
  assert.equal(expired.approvedAt, null, "nobody approved it");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: busy.approvalId, action: "approval.expired" } }), 1);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: busy.approvalId, action: "approval.approved" } }), 0);
  await assert.rejects(afterReview(approvals).approve(artistId, busy.approvalId, owner.email, owner.id), /no longer waiting for approval/);

  // Once the night opens up again, the expired ask does not block a new one.
  await client.memberUnavailability.delete({ where: { id: away.id } });
  const reasked = await slates.stage(artistId, hall.id, first, actor, now);
  assert.notEqual(reasked.approvalId, busy.approvalId);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: reasked.approvalId } })).sourceKey, `date_slate_hold_v1:${hall.id}:${first}:r1`);

  // A rejected ask does not block one either.
  await afterReview(approvals).reject(artistId, reasked.approvalId, owner.email, "Not this one", owner.id);
  const thirdAsk = await slates.stage(artistId, hall.id, first, actor, now);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: thirdAsk.approvalId } })).sourceKey, `date_slate_hold_v1:${hall.id}:${first}:r2`);

  // The venue's contact opts out after staging: approving closes it.
  await client.bookingOptOut.create({ data: { artistId, kind: "domain", value: "example-hall.test", source: "manual" } });
  await assert.rejects(afterReview(approvals).approve(artistId, thirdAsk.approvalId, owner.email, owner.id), (error) =>
    status(error) === 409 && /^This venue can't take a hold request\. This hold request is out of date/.test(error.message));
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: thirdAsk.approvalId } })).status, "expired");

  // Marked do not contact after staging: approving closes it too.
  await client.bookingOptOut.deleteMany({ where: { artistId } });
  const fourthAsk = await slates.stage(artistId, hall.id, first, actor, now);
  await client.venue.update({ where: { id: hall.id }, data: { doNotContact: true } });
  await assert.rejects(afterReview(approvals).approve(artistId, fourthAsk.approvalId, owner.email, owner.id), (error) => status(error) === 409);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: fourthAsk.approvalId } })).status, "expired");
  assert.equal(await client.approvalRequest.count({ where: { artistId, status: "approved" } }), 0);
  assert.equal(booker.email, "Booker@Example-Hall.test");
  assert.deepEqual(providerWork, []);
});

test("an opted-out venue is hidden and refused, by exact, mixed-case or domain entry, and two racing taps share one request", async () => {
  const { artistId, actor } = await band("optout");
  const venue = async (name, email) => {
    const row = await client.venue.create({ data: { artistId, name, city: "Example City", region: "TX", fitScore: 70, driveMinutesFromBase: 20 } });
    if (email) await client.contact.create({ data: { artistId, venueId: row.id, fullName: `${name} booker`, email } });
    return row;
  };
  const exact = await venue("Example Exact", "exact@example-exact.test");
  const mixed = await venue("Example Mixed", "Mixed.Booker@Example-Mixed.TEST");
  const domain = await venue("Example Domain", "talent@shows.example-domain.test");
  const lead = await venue("Example Lead", null);
  const leadContact = await client.contact.create({ data: { artistId, fullName: "Lead booker", email: "lead@example-lead.test" } });
  await client.bookingProspect.create({ data: { artistId, venueId: lead.id, contactId: leadContact.id, kind: "venue", name: "Example Lead", city: "Example City", sourceSystem: "manual", sourceRef: randomUUID() } });
  const open = await venue("Example Open", "open@example-open.test");
  await client.bookingOptOut.createMany({ data: [
    { artistId, kind: "email", value: "exact@example-exact.test", source: "manual" },
    { artistId, kind: "email", value: "mixed.booker@example-mixed.test", source: "manual" },
    { artistId, kind: "domain", value: "example-domain.test", source: "manual" },
    { artistId, kind: "email", value: "lead@example-lead.test", source: "reply" }
  ] });

  const slate = await slates.slate(artistId, 2, now);
  assert.deepEqual([...new Set(slate.entries.map((row) => row.venueId))], [open.id]);
  assert.equal(slate.counts.hiddenDoNotContact, 4);
  for (const name of ["Example Exact", "Example Mixed", "Example Domain", "Example Lead", "example-"]) assert.equal(JSON.stringify(slate).includes(name), false);
  for (const blocked of [exact, mixed, domain, lead]) {
    await assert.rejects(slates.stage(artistId, blocked.id, first, actor, now), (error) =>
      status(error) === 409 && error.message === "This venue can't take a hold request. Nothing was staged.");
  }
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);

  const [one, two] = await Promise.all([slates.stage(artistId, open.id, first, actor, now), slates.stage(artistId, open.id, first, actor, now)]);
  assert.equal(one.approvalId, two.approvalId, "both taps get the same request");
  assert.ok(!one.reused || !two.reused, "one of them created it; neither failed");
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
});

test("a show that runs past midnight blocks both nights", async () => {
  const { artistId } = await band("late");
  await client.venue.create({ data: { artistId, name: "Example Hall", city: "Example City", region: "TX", fitScore: 80, driveMinutesFromBase: 30 } });
  const friday = [first, second, third, fourth].find((date) => day(date).getUTCDay() === 5);
  const saturday = new Date(day(friday).getTime() + 86_400_000).toISOString().slice(0, 10);
  // 10 pm Friday to 1 am Saturday, Chicago time (UTC-6 in winter, UTC-5 in summer; 4 hours late covers both).
  const startsAt = new Date(`${saturday}T04:00:00Z`);
  await client.bandEvent.create({ data: { artistId, type: "gig", title: "Late show", status: "confirmed", startsAt, endsAt: new Date(startsAt.getTime() + 3 * 3_600_000), timezone: "America/Chicago" } });
  const slate = await slates.slate(artistId, 2, now);
  assert.deepEqual(slate.excluded.filter((row) => row.kind === "taken").map((row) => row.date).sort(), [friday, saturday]);
  assert.equal(slate.entries.some((row) => row.date === friday || row.date === saturday), false);
});

test("a city-and-state region does not rank or stage the rest of the state", async () => {
  const { artistId, actor } = await band("regions");
  await client.bandBookingRules.create({ data: { artistId, regions: ["Dallas, TX"] } });
  const dallas = await client.venue.create({ data: { artistId, name: "Example Dallas Room", city: "Dallas", region: "TX", fitScore: 80 } });
  const elPaso = await client.venue.create({ data: { artistId, name: "Example El Paso Room", city: "El Paso", region: "TX", fitScore: 90 } });
  const guymon = await client.venue.create({ data: { artistId, name: "Example Guymon Room", city: "Guymon", region: "OK", fitScore: 70 } });
  const dentonMd = await client.venue.create({ data: { artistId, name: "Example Denton Room", city: "Denton", region: "MD", fitScore: 70 } });
  const dentonTx = await client.venue.create({ data: { artistId, name: "Example Denton Hall", city: "Denton", region: "TX", fitScore: 75 } });

  const dallasSlate = await slates.slate(artistId, 2, now);
  assert.equal(dallasSlate.entries.some((row) => row.venueId === elPaso.id), false);
  assert.equal(dallasSlate.entries.some((row) => row.venueId === dallas.id), true);
  const before = await client.approvalRequest.count({ where: { artistId } });
  await assert.rejects(slates.stage(artistId, elPaso.id, first, actor, now), (error) =>
    status(error) === 409 && /outside your regions/.test(error.message) && /Nothing was staged/.test(error.message));
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), before, "El Paso stages nothing");

  await client.bandBookingRules.update({ where: { artistId }, data: { regions: ["Oklahoma City, OK"] } });
  const okSlate = await slates.slate(artistId, 2, now);
  assert.equal(okSlate.entries.some((row) => row.venueId === guymon.id), false);
  await assert.rejects(slates.stage(artistId, guymon.id, first, actor, now), (error) => status(error) === 409 && /Nothing was staged/.test(error.message));

  await client.bandBookingRules.update({ where: { artistId }, data: { regions: ["TX", "Denton"] } });
  const dentonSlate = await slates.slate(artistId, 2, now);
  assert.equal(dentonSlate.entries.some((row) => row.venueId === dentonMd.id), false);
  assert.equal(dentonSlate.entries.some((row) => row.venueId === dentonTx.id), true);
  assert.equal(dentonSlate.entries.some((row) => row.venueId === elPaso.id), true, "a lone TX entry still covers El Paso");
  await assert.rejects(slates.stage(artistId, dentonMd.id, first, actor, now), (error) => status(error) === 409 && /Nothing was staged/.test(error.message));
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), before);
});

test("Dallas with a region of GA, USA is not ranked and stage writes no hold", async () => {
  const { artistId, actor } = await band("ga-usa");
  await client.bandBookingRules.create({ data: { artistId, regions: ["Dallas, TX"] } });
  const dallas = await client.venue.create({ data: { artistId, name: "Example Dallas USA", city: "Dallas", region: "GA, USA", fitScore: 90 } });
  const real = await client.venue.create({ data: { artistId, name: "Example Dallas Room", city: "Dallas", region: "TX, USA", fitScore: 80 } });
  const slate = await slates.slate(artistId, 2, now);
  assert.equal(slate.entries.some((row) => row.venueId === dallas.id), false, "GA, USA is not ranked under Dallas, TX");
  assert.equal(slate.entries.some((row) => row.venueId === real.id), true, "TX, USA is still Dallas");
  const before = await client.approvalRequest.count({ where: { artistId } });
  await assert.rejects(slates.stage(artistId, dallas.id, first, actor, now), (error) =>
    status(error) === 409 && /outside your regions/.test(error.message) && /Nothing was staged/.test(error.message));
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), before, "GA, USA stages nothing");
});

test("Los Angeles with region Greater LA or East LA is not ranked and stage writes no hold", async () => {
  const { artistId, actor } = await band("louisiana");
  await client.bandBookingRules.create({ data: { artistId, regions: ["LA"] } });
  const greater = await client.venue.create({ data: { artistId, name: "Example Greater", city: "Los Angeles", region: "Greater LA", fitScore: 90 } });
  const east = await client.venue.create({ data: { artistId, name: "Example East", city: "Los Angeles", region: "East LA", fitScore: 85 } });
  const real = await client.venue.create({ data: { artistId, name: "Example Shreveport", city: "Shreveport", region: "LA", fitScore: 70 } });
  const slate = await slates.slate(artistId, 2, now);
  assert.equal(slate.entries.some((row) => row.venueId === greater.id), false, "Greater LA is not Louisiana");
  assert.equal(slate.entries.some((row) => row.venueId === east.id), false, "East LA is not Louisiana");
  assert.equal(slate.entries.some((row) => row.venueId === real.id), true, "a region of LA is Louisiana");
  const before = await client.approvalRequest.count({ where: { artistId } });
  await assert.rejects(slates.stage(artistId, greater.id, first, actor, now), (error) =>
    status(error) === 409 && /outside your regions/.test(error.message) && /Nothing was staged/.test(error.message));
  await assert.rejects(slates.stage(artistId, east.id, first, actor, now), (error) =>
    status(error) === 409 && /Nothing was staged/.test(error.message));
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), before, "Los Angeles stages nothing");
  const staged = await slates.stage(artistId, real.id, first, actor, now);
  assert.equal(staged.reused, false);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), before + 1, "Shreveport stages a hold");
});
