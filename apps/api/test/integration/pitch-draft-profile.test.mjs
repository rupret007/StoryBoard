import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import approvalsMod from "../../dist/approvals/approvals.service.js";
import campaignsMod from "../../dist/booking/booking-campaigns.service.js";
import profilesMod from "../../dist/booking/booking-profiles.service.js";
import profilesControllerMod from "../../dist/booking/booking-profiles.controller.js";
import membershipMod from "../../dist/auth/membership.service.js";
import rolesMod from "../../dist/auth/role-policy.service.js";
import mockMod from "../../dist/integrations/adapters/mock/mock-adapters.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

test("a first pitch draft saves before the booking profile is complete, and approval still waits", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Pitch Band", slug: `example-pitch-draft-${suffix}` } });
  const other = await client.artist.create({ data: { name: "Example Other Band", slug: `example-pitch-other-${suffix}` } });
  const actor = await client.operator.create({ data: { email: `example-pitch-${suffix}@example.test` } });
  t.after(async () => {
    await client.bookingCampaign.deleteMany({ where: { artistId: { in: [artist.id, other.id] } } });
    await client.auditEvent.deleteMany({ where: { artistId: { in: [artist.id, other.id] } } });
    await client.artist.deleteMany({ where: { id: { in: [artist.id, other.id] } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "owner" } });
  await client.artistMembership.create({ data: { artistId: other.id, operatorId: actor.id, role: "owner" } });

  const audit = new auditMod.AuditService(prisma);
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, {
    resolveForArtist: async () => mockMod.mockAdapters,
    artistHasGoogleConnection: async () => false
  }, { enqueueApprovalNotify: async () => undefined });
  const profiles = new profilesMod.BookingProfilesService(prisma, audit);
  const campaigns = new campaignsMod.BookingCampaignsService(prisma, audit, profiles, approvals);

  await profiles.put(other.id, {
    homeCity: "Other City", genres: ["folk"], targetCapacityMin: 80, targetCapacityMax: 200,
    bookingPitch: "Other band pitch.", pressKitUrl: "https://example.com/other-epk"
  });
  await profiles.put(artist.id, { pressKitUrl: "https://example.com/epk", typicalDraw: 120 });

  const campaign = await campaigns.create(artist.id, {
    name: "First booking pitch",
    subjectTemplate: "Hi {{contactName}}",
    bodyTemplate: "{{bookingPitch}}",
    defaultFollowUpDays: 7,
    deliveryMode: "draft_only"
  }, actor.email, actor.id);
  assert.equal(campaign.status, "draft");
  assert.equal(await client.bookingCampaign.count({ where: { artistId: artist.id } }), 1);

  const contact = await client.contact.create({
    data: { artistId: artist.id, fullName: "Example Booker", email: "booker@example.test" }
  });
  const prospect = await client.bookingProspect.create({
    data: { artistId: artist.id, kind: "venue", status: "qualified", name: "Example Hall", city: "Example City", contactId: contact.id }
  });
  const recipient = await campaigns.addRecipient(artist.id, campaign.id, { prospectId: prospect.id }, actor.email, actor.id);
  assert.equal(recipient.status, "ready");

  await assert.rejects(
    () => campaigns.prepareApproval(artist.id, campaign.id, {}, actor.email, actor.id),
    (error) => error?.getStatus?.() === 400 && /booking profile/.test(error.message)
  );
  assert.equal(await client.approvalRequest.count({ where: { artistId: artist.id } }), 0);

  const saved = await profiles.put(artist.id, {
    homeCity: "Example City", genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 400,
    bookingPitch: "A tight live show."
  }, actor.email, actor.id);
  assert.equal(saved.ready, true);
  assert.equal(saved.profile.pressKitUrl, "https://example.com/epk");
  assert.equal(saved.profile.typicalDraw, 120);

  const otherProfile = await profiles.get(other.id);
  assert.equal(otherProfile.profile.homeCity, "Other City");
  assert.equal(otherProfile.profile.pressKitUrl, "https://example.com/other-epk");

  const prepared = await campaigns.prepareApproval(artist.id, campaign.id, {}, actor.email, actor.id);
  assert.equal(prepared.previews.length, 1);
  assert.match(prepared.previews[0].body, /A tight live show/);
  assert.equal(await client.approvalRequest.count({ where: { artistId: artist.id, status: "pending" } }), 1);
});

test("everyone who sees the booking facts form can save it, and nobody else can", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Pitch Band", slug: `example-pitch-roles-${suffix}` } });
  const other = await client.artist.create({ data: { name: "Example Other Band", slug: `example-pitch-roles-other-${suffix}` } });
  const people = {};
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: [artist.id, other.id] } } });
    await client.artist.deleteMany({ where: { id: { in: [artist.id, other.id] } } });
    await client.operator.deleteMany({ where: { id: { in: Object.values(people).map(({ id }) => id) } } });
    await client.$disconnect();
  });
  for (const [name, artistId, role] of [["owner", artist.id, "owner"], ["member", artist.id, "member"], ["viewer", artist.id, "viewer"], ["outsider", other.id, "owner"]]) {
    people[name] = await client.operator.create({ data: { email: `example-${name}-${suffix}@example.test` } });
    await client.artistMembership.create({ data: { artistId, operatorId: people[name].id, role } });
  }
  const controller = new profilesControllerMod.BookingProfilesController(
    new profilesMod.BookingProfilesService(prisma, new auditMod.AuditService(prisma)),
    new membershipMod.MembershipService(prisma),
    new rolesMod.RolePolicyService(prisma)
  );
  const facts = (homeCity) => ({ homeCity, genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 400, bookingPitch: "A tight live show." });
  const save = (who, homeCity) => controller.put(facts(homeCity), people[who], {}, artist.id);

  assert.equal((await save("owner", "Owner City")).ready, true);
  assert.equal((await save("member", "Member City")).ready, true);
  for (const who of ["viewer", "outsider"]) {
    await assert.rejects(save(who, "Wrong City"), (error) => error?.getStatus?.() === 403, who);
  }
  assert.equal((await controller.get(people.viewer, {}, artist.id)).profile.homeCity, "Member City");
  assert.equal((await client.artistBookingProfile.count({ where: { artistId: other.id } })), 0);
});
