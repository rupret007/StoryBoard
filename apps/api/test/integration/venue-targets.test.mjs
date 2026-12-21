import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bandToday } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, rulesMod, serviceMod, controllerMod, membershipMod, rolesMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("booking/band-rules.service.js"),
  load("venues/venue-targets.service.js"),
  load("venues/venue-targets.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const service = new serviceMod.VenueTargetsService(prisma, audit, new rulesMod.BandRulesService(prisma));
const controller = new controllerMod.VenueTargetsController(service, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const DAY = 86_400_000;
const ZONE = "America/Chicago";
const status = (error) => error?.getStatus?.();
const req = {};

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-targets-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: ZONE } });
  return { artist, owner: await operator(artist.id, "owner") };
}

async function venue(artistId, name, patch = {}, email = true) {
  const row = await client.venue.create({ data: { artistId, name, city: "Example City", region: "TX", ...patch } });
  if (email) await client.contact.create({ data: { artistId, venueId: row.id, fullName: "Example Booker", email: `booker-${randomUUID().slice(0, 8)}@example.com` } });
  return row;
}

test("pitch list ranks this band's venues, leaves out DNC, in-progress and recent contact, and flags rules", async () => {
  const { artist } = await band("rank");
  const other = await band("rank-other");
  const artistId = artist.id;
  const viewer = await operator(artistId, "viewer");
  const now = new Date();

  const good = await venue(artistId, "Example Good Room", { fitScore: 80, relationshipTier: "warm", driveMinutesFromBase: 60 });
  const far = await venue(artistId, "Example Far Room", { fitScore: 90, driveMinutesFromBase: 400 });
  const dnc = await venue(artistId, "Example Closed Door", { doNotContact: true, doNotContactReason: "Asked us to stop", doNotContactAt: now });
  const busy = await venue(artistId, "Example Busy Room");
  await client.bookingOpportunity.create({ data: { artistId, venueId: busy.id, title: "Example talk", stage: "conversation" } });
  const called = await venue(artistId, "Example Called Room");
  await client.venueTouch.create({ data: { artistId, venueId: called.id, kind: "call", occurredOn: new Date(`${bandToday(new Date(now.getTime() - 5 * DAY), ZONE)}T00:00:00.000Z`), summary: "Called" } });
  const noted = await venue(artistId, "Example Noted Room");
  await client.venueTouch.create({ data: { artistId, venueId: noted.id, kind: "note", occurredOn: new Date(`${bandToday(new Date(now.getTime() - 2 * DAY), ZONE)}T00:00:00.000Z`), summary: "Just a note" } });
  const form = await venue(artistId, "Example Form Room", { notes: "Website: https://example.com/book" }, false);
  const phone = await venue(artistId, "Example Phone Room", {}, false);
  await venue(other.artist.id, "Example Other Band Room");

  let list = await controller.list(viewer, req, artistId);
  assert.equal(list.today, bandToday(now, ZONE));
  assert.deepEqual(list.rules, { configured: false, approved: false, maxDriveMinutes: null, regions: [] });
  const pitchIds = list.pitch.map((row) => row.venueId);
  assert.ok(pitchIds.includes(good.id) && pitchIds.includes(far.id) && pitchIds.includes(noted.id), "a note is not contact");
  assert.equal(pitchIds.indexOf(far.id) < pitchIds.indexOf(good.id), false, "warm and rated ranks first with no rules");
  const goodFit = list.pitch.find((row) => row.venueId === good.id).fit;
  const goodDistance = goodFit.factors.find((row) => row.factor === "distance");
  assert.equal(goodDistance.known, false, "no band drive limit: distance is unknown, not a guessed default");
  assert.equal(goodDistance.reason, "No drive limit set, so distance is left out");
  assert.equal(goodFit.basedOn, 1, "only the tier is known");
  assert.equal(goodFit.score, null, "a tier plus a drive time with no limit is too few facts for a score");
  assert.deepEqual(list.callLane.map((row) => [row.venueId, row.contactPath]).sort(), [[form.id, "web_form"], [phone.id, "call"]].sort());
  assert.deepEqual(list.excluded.map((row) => [row.venueId, row.reason]), [
    [busy.id, "Already in progress (Talking)"],
    [called.id, "Contacted 5 days ago"],
    [dnc.id, "Marked do not contact"]
  ]);
  const text = JSON.stringify(list);
  assert.equal(text.includes("Example Other Band Room"), false, "another band's venues never show");
  assert.equal(text.includes("@example.com") || text.includes("Asked us to stop"), false, "no contact details or DNC reasons");

  await client.bandBookingRules.create({ data: { artistId, maxDriveMinutes: 120 } });
  list = await controller.list(viewer, req, artistId);
  assert.equal(list.rules.configured, true);
  const farRow = list.pitch.find((row) => row.venueId === far.id);
  assert.deepEqual(farRow.ruleWarnings, ["400 minutes away; your limit is 120."]);
  assert.equal(list.pitch.at(-1).venueId, far.id, "a broken rule ranks last but is still shown");
});

test("call / web-form lane makes one task per venue for members only, and refuses DNC, email venues and other bands", async () => {
  const { artist } = await band("lane");
  const other = await band("lane-other");
  const artistId = artist.id;
  const viewer = await operator(artistId, "viewer");
  const member = await operator(artistId, "member");
  const phone = await venue(artistId, "Example Phone Room", {}, false);
  const form = await venue(artistId, "Example Form Room", { notes: "Website: https://example.com/book" }, false);
  const emailed = await venue(artistId, "Example Email Room");
  const dnc = await venue(artistId, "Example Closed Door", { doNotContact: true }, false);
  const elsewhere = await venue(other.artist.id, "Example Elsewhere", {}, false);

  await assert.rejects(controller.contactTask(phone.id, viewer, req, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.contactTask(dnc.id, member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.contactTask(emailed.id, member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.contactTask(elsewhere.id, member, req, artistId), (error) => status(error) === 404);

  const first = await controller.contactTask(phone.id, member, req, artistId);
  assert.equal(first.created, true);
  assert.equal(first.path, "call");
  assert.equal(first.title, "Call: Example Phone Room (ask about open dates and how they book)");
  const again = await controller.contactTask(phone.id, member, req, artistId);
  assert.deepEqual([again.created, again.taskId], [false, first.taskId]);
  const formTask = await controller.contactTask(form.id, member, req, artistId);
  assert.equal(formTask.path, "web_form");

  const [a, b] = await Promise.all([controller.contactTask(form.id, member, req, artistId), controller.contactTask(form.id, member, req, artistId)]);
  assert.equal(a.taskId, formTask.taskId);
  assert.equal(b.taskId, formTask.taskId);

  assert.equal(await client.task.count({ where: { artistId } }), 2);
  assert.equal(await client.task.count({ where: { artistId: other.artist.id } }), 0);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "venue.contact_task_created" } }), 2);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "a task only; nothing to send");
});

test("each pitch row carries a six-factor fit score built from this band's profile, rules and show outcomes", async () => {
  const { artist } = await band("fit");
  const artistId = artist.id;
  const viewer = await operator(artistId, "viewer");
  await client.artistBookingProfile.create({ data: { artistId, targetCapacityMin: 100, targetCapacityMax: 300, typicalDraw: 120, genres: ["Rock"] } });
  await client.bandBookingRules.create({ data: { artistId, maxDriveMinutes: 180 } });
  const played = await venue(artistId, "Example Played Room", { capacity: 200, driveMinutesFromBase: 40, relationshipTier: "regular", genres: ["Rock", "punk"] });
  await client.venueTouch.create({
    data: { artistId, venueId: played.id, kind: "show_outcome", occurredOn: new Date("2026-10-01T00:00:00.000Z"), summary: "Went well", paidAsAgreed: true, wouldRebook: "yes" }
  });
  const big = await venue(artistId, "Example Big Room", { capacity: 2000, driveMinutesFromBase: 400, relationshipTier: "cold" });
  const bare = await venue(artistId, "Example Bare Room");

  const list = await controller.list(viewer, req, artistId);
  const rowOf = (id) => list.pitch.find((row) => row.venueId === id);
  const top = rowOf(played.id);
  assert.equal(top.fit.score, 100);
  assert.equal(top.fit.basedOn, 6, "shared genre now fills the sixth factor");
  assert.ok(top.reasons.includes("Fit score 100/100 (6 of 6 factors)"));
  assert.equal(top.fit.factors.find((row) => row.factor === "outcomes").reason, "Last show here: you would rebook");
  assert.equal(top.fit.factors.find((row) => row.factor === "genre").known, true);
  assert.equal(top.fit.factors.find((row) => row.factor === "genre").reason, "Shared genre: rock");
  assert.equal(rowOf(big.id).fit.score, 0);
  assert.equal(rowOf(big.id).fit.factors.find((row) => row.factor === "genre").known, false, "no genres on the venue: still unknown, never guessed");
  assert.equal(rowOf(bare.id).fit.score, null, "no capacity, drive or tier: no score claimed");
  assert.equal(list.pitch[0].venueId, played.id);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "ranking only; nothing to send");
});
