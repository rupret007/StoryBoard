import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bandToday, bookingCopyLintViolations, shortNoticeWindow } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, approvalsMod, profilesMod, campaignsMod, shortMod, controllerMod, membershipMod, rolesMod, mockMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/booking-profiles.service.js"),
  load("booking/booking-campaigns.service.js"),
  load("booking/short-notice.service.js"),
  load("booking/short-notice.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("integrations/adapters/mock/mock-adapters.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const approvals = new approvalsMod.ApprovalsService(prisma, audit, { resolveForArtist: async () => mockMod.mockAdapters }, { enqueueApprovalNotify: async () => undefined });
const profiles = new profilesMod.BookingProfilesService(prisma, audit);
const campaigns = new campaignsMod.BookingCampaignsService(prisma, audit, profiles, approvals);
const service = new shortMod.ShortNoticeService(prisma, campaigns, audit);
const controller = new controllerMod.ShortNoticeController(service, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const req = {};
const status = (error) => error?.getStatus?.();
const today = bandToday(new Date(), "America/Chicago");
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com`, name: `Example ${role}` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: row.name };
}

async function band(label, preferredShowDays = [5, 6]) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-short-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  const artistId = artist.id;
  await client.managerSettings.create({ data: { artistId, timezone: "America/Chicago" } });
  await profiles.put(artistId, { homeCity: "Example City", genres: ["indie rock"], preferredShowDays, typicalDraw: 150, bookingPitch: "We'd love to play your room.", targetCapacityMin: 100, targetCapacityMax: 250 });
  return { artistId, owner: await operator(artistId, "owner"), member: await operator(artistId, "member"), viewer: await operator(artistId, "viewer") };
}

async function venueProspect(artistId, name, city, { email = true, dnc = false } = {}) {
  const venue = await client.venue.create({ data: { artistId, name, city, doNotContact: dnc } });
  const contact = email ? await client.contact.create({ data: { artistId, venueId: venue.id, fullName: `${name} Booker`, email: `${name.toLowerCase().replace(/\W+/g, "-")}@example.com` } }) : null;
  return client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city, venueId: venue.id, ...(contact ? { contactId: contact.id } : {}) } });
}

test("preview: open preferred nights in the window, and this market's pitchable venues by name only", async () => {
  const ctx = await band("preview");
  const { artistId } = ctx;
  const window = shortNoticeWindow(today, 2);
  const expected = [];
  for (let day = addDays(today, 1); day <= window.end; day = addDays(day, 1)) if ([5, 6].includes(weekdayOf(day))) expected.push(day);
  const booked = expected[0];
  await client.bandEvent.create({ data: { artistId, type: "gig", title: "Example Show", startsAt: new Date(`${addDays(booked, 1)}T02:00:00Z`) } });

  const a = await venueProspect(artistId, "Example Hall", "Oklahoma City");
  const pitched = await venueProspect(artistId, "Example Pitched Room", "Oklahoma City");
  await venueProspect(artistId, "Example Closed Door", "Oklahoma City", { dnc: true });
  await venueProspect(artistId, "Example No Email", "Oklahoma City", { email: false });
  await venueProspect(artistId, "Example Austin Bar", "Austin");
  const older = await client.bookingCampaign.create({ data: { artistId, name: "Example run", subjectTemplate: "Booking", bodyTemplate: "Hi" } });
  await client.bookingCampaignRecipient.create({ data: { campaignId: older.id, prospectId: pitched.id, contactId: pitched.contactId, status: "approval_requested" } });

  const view = await controller.preview({ city: " oklahoma  city ", weeks: "2" }, ctx.viewer, req, artistId);
  assert.deepEqual(view.window, { start: today, end: window.end });
  assert.deepEqual(view.dates, expected.filter((day) => day !== booked).slice(0, 6), "preferred nights, after today, minus booked gigs");
  assert.equal(view.followUpDays, 2);
  assert.deepEqual(view.venues.map((venue) => [venue.name, venue.inOpenPitch]), [["Example Hall", false], ["Example Pitched Room", true]]);
  assert.ok(view.venues.every((venue) => Object.keys(venue).sort().join() === "city,inOpenPitch,name,prospectId"), "no contact details");
  assert.equal("contacts" in view, false);
  assert.deepEqual(view.markets, [{ city: "Oklahoma City", venues: 2 }, { city: "Austin", venues: 1 }]);
  assert.equal(view.venues[0].prospectId, a.id);
  await assert.rejects(controller.preview({ city: "Oklahoma City", weeks: "9" }, ctx.viewer, req, artistId), (error) => status(error) === 400);
  const markets = await controller.preview({ weeks: "2" }, ctx.viewer, req, artistId);
  assert.deepEqual(markets.venues, [], "no city: markets and nights only");
  assert.deepEqual(markets.markets, view.markets);
});

test("create: a member makes a draft-only short-notice campaign; nothing waits in Approvals until an owner prepares it", async () => {
  const ctx = await band("create");
  const other = await band("create-other");
  const { artistId } = ctx;
  const a = await venueProspect(artistId, "Example Hall", "Oklahoma City");
  const b = await venueProspect(artistId, "Example Room", "Oklahoma City");
  const closed = await venueProspect(artistId, "Example Closed Door", "Oklahoma City", { dnc: true });
  const austin = await venueProspect(artistId, "Example Austin Bar", "Austin");
  const foreign = await venueProspect(other.artistId, "Example Foreign Hall", "Oklahoma City");
  const body = (ids, weeks = 1) => ({ city: "Oklahoma City", weeks, prospectIds: ids });

  await assert.rejects(controller.create(body([a.id]), ctx.viewer, req, artistId), (error) => status(error) === 403);
  for (const bad of [closed.id, austin.id, foreign.id]) {
    await assert.rejects(controller.create(body([a.id, bad]), ctx.member, req, artistId), (error) => status(error) === 400, bad);
  }
  await assert.rejects(controller.create({ ...body([a.id]), send: true }, ctx.member, req, artistId), (error) => status(error) === 400);
  assert.equal(await client.bookingCampaign.count({ where: { artistId } }), 0, "refusals create nothing");

  const result = await controller.create(body([a.id, b.id, a.id], 2), ctx.member, req, artistId);
  const campaign = await client.bookingCampaign.findUniqueOrThrow({ where: { id: result.campaign.id }, include: { recipients: true } });
  assert.equal(campaign.status, "draft");
  assert.equal(campaign.deliveryMode, "draft_only");
  assert.equal(campaign.defaultFollowUpDays, 2);
  assert.equal(campaign.dateWindowStart.toISOString().slice(0, 10), today);
  assert.equal(campaign.dateWindowEnd.toISOString().slice(0, 10), shortNoticeWindow(today, 2).end);
  assert.match(campaign.name, /^Oklahoma City short notice: [A-Z][a-z]{2} \d{1,2}( to [A-Z][a-z]{2} \d{1,2})?$/);
  assert.deepEqual(campaign.recipients.map((row) => row.prospectId).sort(), [a.id, b.id].sort());
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "nothing prepared or sent");
  const event = await client.auditEvent.findFirstOrThrow({ where: { artistId, action: "booking_campaign.short_notice_created" } });
  assert.deepEqual(event.metadata, { weeks: 2, dates: result.dates.length, venues: 2, alreadyPitched: 0 });

  const prepared = await campaigns.prepareApproval(artistId, campaign.id, {}, ctx.owner.email, ctx.owner.id);
  assert.equal(prepared.approval.status, "pending");
  const text = prepared.previews[0].body;
  assert.match(text, /looking to play in Oklahoma City[^.]*\. Open dates we can offer: /);
  assert.match(text, /Could we open a show you already have booked at Example (Hall|Room)/);
  assert.deepEqual(bookingCopyLintViolations(`${prepared.previews[0].subject}\n${text}`), []);
});

test("no open nights in the window is refused plainly", async () => {
  const ctx = await band("full", [0, 1, 2, 3, 4, 5, 6]);
  const { artistId } = ctx;
  const a = await venueProspect(artistId, "Example Hall", "Oklahoma City");
  const { end } = shortNoticeWindow(today, 1);
  for (let day = addDays(today, 1); day <= end; day = addDays(day, 1)) {
    await client.bandEvent.create({ data: { artistId, type: "gig", title: "Example Show", startsAt: new Date(`${day}T20:00:00Z`) } });
  }
  assert.deepEqual((await service.preview(artistId, { city: "Oklahoma City", weeks: 1 })).dates, []);
  await assert.rejects(controller.create({ city: "Oklahoma City", weeks: 1, prospectIds: [a.id] }, ctx.member, req, artistId),
    (error) => status(error) === 400 && /No open nights/.test(error.message));
});

test("a campaign with a later date window only offers nights inside it", async () => {
  const ctx = await band("window", [0, 1, 2, 3, 4, 5, 6]);
  const { artistId } = ctx;
  const a = await venueProspect(artistId, "Example Hall", "Oklahoma City");
  const start = addDays(today, 30);
  const campaign = await campaigns.create(artistId, { name: "Example spring", dateWindowStart: `${start}T00:00:00.000Z`, dateWindowEnd: `${addDays(today, 45)}T23:59:59.000Z`,
    subjectTemplate: "Booking", bodyTemplate: "{{openDates}}" });
  await campaigns.addRecipient(artistId, campaign.id, { prospectId: a.id, contactId: a.contactId });
  const prepared = await campaigns.prepareApproval(artistId, campaign.id, {}, ctx.owner.email, ctx.owner.id);
  const label = (day) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(day));
  const expected = Array.from({ length: 6 }, (_, i) => label(addDays(start, i)));
  assert.equal(prepared.previews[0].body, `Open dates we can offer: ${expected.join("; ")}.`);
});

test("a venue lead that is not qualified is never offered and never leaves a half-made draft", async () => {
  const ctx = await band("unqualified");
  const { artistId } = ctx;
  const ready = await venueProspect(artistId, "Example Hall", "Oklahoma City");
  const lead = await venueProspect(artistId, "Example New Lead", "Oklahoma City");
  await client.bookingProspect.update({ where: { id: lead.id }, data: { status: "discovered" } });

  const view = await controller.preview({ city: "Oklahoma City", weeks: "2" }, ctx.member, req, artistId);
  assert.deepEqual(view.venues.map((venue) => venue.name), ["Example Hall"]);
  assert.deepEqual(view.markets, [{ city: "Oklahoma City", venues: 1 }]);
  await assert.rejects(controller.create({ city: "Oklahoma City", weeks: 2, prospectIds: [ready.id, lead.id] }, ctx.member, req, artistId),
    (error) => status(error) === 400 && /^Pick qualified Oklahoma City venues/.test(error.message));
  assert.equal(await client.bookingCampaign.count({ where: { artistId } }), 0);
});

test("a failure while adding venues saves nothing, and a retry or double tap leaves one draft", async () => {
  const ctx = await band("retry");
  const { artistId } = ctx;
  // A new band has no booking facts yet. The draft still saves; review waits for them.
  await client.artistBookingProfile.update({ where: { artistId }, data: { homeCity: null, bookingPitch: null } });
  const a = await venueProspect(artistId, "Example Hall", "Oklahoma City");
  const b = await venueProspect(artistId, "Example Room", "Oklahoma City");
  const body = { city: "Oklahoma City", weeks: 2, prospectIds: [a.id, b.id] };

  const addRecipient = campaigns.addRecipient;
  let calls = 0;
  campaigns.addRecipient = function (...args) {
    calls += 1;
    if (calls === 2) throw new Error("connection lost");
    return addRecipient.apply(this, args);
  };
  try {
    await assert.rejects(controller.create(body, ctx.member, req, artistId), /connection lost/);
  } finally {
    delete campaigns.addRecipient;
  }
  assert.equal(await client.bookingCampaign.count({ where: { artistId } }), 0, "no half-made draft");
  assert.equal(await client.auditEvent.count({ where: { artistId, action: { startsWith: "booking_campaign." } } }), 0, "no history for a draft that was not saved");

  const [first, second] = await Promise.all([
    controller.create(body, ctx.member, req, artistId),
    controller.create({ ...body, prospectIds: [b.id, a.id] }, ctx.member, req, artistId)
  ]);
  const third = await controller.create(body, ctx.member, req, artistId);
  assert.equal(second.campaign.id, first.campaign.id);
  assert.equal(third.campaign.id, first.campaign.id);
  assert.equal(await client.bookingCampaign.count({ where: { artistId } }), 1);
  assert.equal(await client.bookingCampaignRecipient.count({ where: { campaign: { artistId } } }), 2);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "booking_campaign.short_notice_created" } }), 1);
  await assert.rejects(campaigns.prepareApproval(artistId, first.campaign.id, {}, ctx.owner.email, ctx.owner.id), /Complete the booking profile/);

  const other = await controller.create({ ...body, prospectIds: [a.id] }, ctx.member, req, artistId);
  assert.notEqual(other.campaign.id, first.campaign.id, "a different venue list is a different draft");

  const booker = await client.contact.create({ data: { artistId, fullName: "Example New Booker", email: "new-booker@example.com" } });
  await client.bookingProspect.update({ where: { id: a.id }, data: { contactId: booker.id } });
  const fresh = await controller.create({ ...body, prospectIds: [a.id] }, ctx.member, req, artistId);
  assert.deepEqual(fresh.campaign.recipients.map((row) => row.contactId), [booker.id], "a new booker never gets the old address back");
});
