import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, serviceMod, controllerMod, membershipMod] = await Promise.all([
  load("lib/prisma.js"),
  load("booking/booking-next-actions.service.js"),
  load("booking/booking-next-actions.controller.js"),
  load("auth/membership.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const { OfferCoachService } = await load("booking/offer-coach.service.js");
const service = new serviceMod.BookingNextActionsService(prisma, new OfferCoachService(prisma, {}));
const controller = new controllerMod.BookingNextActionsController(service, new membershipMod.MembershipService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.bookingProspect.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const now = new Date("2026-12-04T18:00:00.000Z");
const status = (error) => error?.getStatus?.();

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-nba-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  const viewer = await client.operator.create({ data: { email: `viewer-${randomUUID().slice(0, 8)}@example.com`, name: "Example viewer" } });
  created.operators.push(viewer.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: viewer.id, role: "viewer" } });
  return { artistId: artist.id, viewer };
}

test("open bookings get one explainable next step; other bands, contacts and closed rows stay out", async () => {
  const { artistId } = await band("main");
  const other = await band("other");
  const venue = await client.venue.create({
    data: { artistId, name: "Example Hall", city: "Example City", doNotContact: false, relationshipTier: "regular" }
  });
  const secret = await client.venue.create({
    data: { artistId, name: "Quiet Room", city: "Example City", doNotContact: true, doNotContactReason: "private reason" }
  });
  const due = await client.bookingOpportunity.create({
    data: { artistId, venueId: venue.id, title: "Example Hall show", stage: "outreach", targetDate: new Date("2026-12-18T00:00:00Z") }
  });
  const dropped = await client.bookingOpportunity.create({
    data: { artistId, venueId: secret.id, title: "Quiet Room show", stage: "conversation" }
  });
  const held = await client.bookingOpportunity.create({
    data: { artistId, title: "Example Room hold", stage: "hold", holdExpiresOn: new Date("2026-12-06T00:00:00Z") }
  });
  await client.bookingOpportunity.create({
    data: { artistId, title: "Already booked", stage: "confirmed", targetDate: new Date("2026-12-18T00:00:00Z") }
  });
  await client.bookingOpportunity.create({
    data: { artistId: other.artistId, title: "Other band show", stage: "outreach" }
  });
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Example pitch", subjectTemplate: "Hello", bodyTemplate: "Hello from the band." }
  });
  const prospect = await client.bookingProspect.create({
    data: { artistId, venueId: venue.id, kind: "venue", name: "Example Hall", city: "Example City" }
  });
  await client.bookingCampaignRecipient.create({
    data: {
      campaignId: campaign.id,
      prospectId: prospect.id,
      opportunityId: due.id,
      status: "sent",
      followUpDueAt: new Date("2026-12-03T00:00:00Z"),
      followUpCount: 1,
      lastFollowUpAt: new Date("2026-11-20T00:00:00Z")
    }
  });

  const view = await service.list(artistId, now);
  const byTitle = Object.fromEntries(view.items.map((item) => [item.title, item]));
  assert.equal(byTitle["Example Hall show"].action, "call");
  assert.match(byTitle["Example Hall show"].reason, /will not place the call/);
  assert.equal(byTitle["Example Hall show"].inputs.callPreferred, true);
  assert.equal(byTitle["Example Hall show"].inputs.followUpDue, true);
  assert.equal(byTitle["Example Hall show"].venueName, "Example Hall");
  assert.equal(byTitle["Example Hall show"].href, "/booking");
  assert.equal(byTitle["Quiet Room show"].action, "drop");
  assert.match(byTitle["Quiet Room show"].reason, /do not contact/);
  assert.equal(byTitle["Example Room hold"].action, "hold");
  assert.match(byTitle["Example Room hold"].reason, /ends in 2 days/);
  assert.equal(byTitle["Already booked"], undefined);
  assert.equal(byTitle["Other band show"], undefined);
  assert.ok(view.needsPerson.every((item) => item.action !== "wait"));
  const json = JSON.stringify(view);
  assert.doesNotMatch(json, /@|private reason|Other band|Already booked|viewer-/, "no contacts, notes, other bands or closed rows");
});

test("any band role reads it; another band's header is refused; reading writes nothing", async () => {
  const ctx = await band("roles");
  const other = await band("roles-other");
  const view = await controller.list(ctx.viewer, {}, ctx.artistId);
  assert.ok(Array.isArray(view.items));
  assert.equal(typeof view.generatedAt, "string");
  await assert.rejects(controller.list(ctx.viewer, {}, other.artistId), (error) => [403, 404].includes(status(error)));
  assert.equal(await client.auditEvent.count({ where: { artistId: ctx.artistId } }), 0, "reading writes nothing");
});

test("a booking whose contact hard-bounced is dropped with a way forward, and the address never shows", async () => {
  const { artistId } = await band("bounce");
  const venue = await client.venue.create({ data: { artistId, name: "Example Club", city: "Example City" } });
  const booking = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: "Example Club show", stage: "outreach" } });
  const live = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: "Example Club second room", stage: "outreach" } });
  const campaign = await client.bookingCampaign.create({ data: { artistId, name: "Example pitch", subjectTemplate: "Hello", bodyTemplate: "Hello from the band." } });
  const prospect = await client.bookingProspect.create({ data: { artistId, venueId: venue.id, kind: "venue", name: "Example Club", city: "Example City" } });
  const second = await client.bookingProspect.create({ data: { artistId, venueId: venue.id, kind: "venue", name: "Example Club second room", city: "Example City" } });
  const dead = await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Example Booker", email: "Gone@Example-Club.test" } });
  const working = await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Example Second", email: "rooms@example-club.test" } });
  await client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id, contactId: dead.id, opportunityId: booking.id, status: "replied" } });
  await client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: second.id, contactId: working.id, opportunityId: live.id, status: "sent" } });
  await client.bookingOptOut.create({ data: { artistId, kind: "email", value: "gone@example-club.test", source: "bounce" } });
  // A manual opt-out of the working address is not a bounce.
  await client.bookingOptOut.create({ data: { artistId, kind: "email", value: "rooms@example-club.test", source: "manual" } });

  const view = await service.list(artistId, now);
  const byTitle = Object.fromEntries(view.items.map((item) => [item.title, item]));
  assert.equal(byTitle["Example Club show"].action, "drop");
  assert.equal(byTitle["Example Club show"].inputs.bounced, true);
  assert.match(byTitle["Example Club show"].reason, /bounced.*phone or their booking form/);
  assert.equal(byTitle["Example Club second room"].inputs.bounced, false);
  assert.equal(byTitle["Example Club second room"].action, "drop", "a manual opt-out must drop at list time, same as prepare/execute");
  assert.equal(byTitle["Example Club second room"].inputs.optedOut, true);
  assert.match(byTitle["Example Club second room"].reason, /asked not to be pitched/);
  assert.doesNotMatch(JSON.stringify(view), /@/, "no addresses in the view");
});
