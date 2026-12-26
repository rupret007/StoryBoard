import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import { parsePastedSetup } from "@storyboard/shared";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import membershipMod from "../../dist/auth/membership.service.js";
import rolesMod from "../../dist/auth/role-policy.service.js";
import controllerMod from "../../dist/setup/setup-import.controller.js";
import serviceMod from "../../dist/setup/setup-import.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const status = (code) => (error) => error?.getStatus?.() === code;

async function setup(t) {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const [artist, other] = [
    await client.artist.create({ data: { name: "Example Band", slug: `setup-import-${suffix}` } }),
    await client.artist.create({ data: { name: "Other Band", slug: `setup-import-other-${suffix}` } })
  ];
  const people = {};
  for (const [name, artistId, role] of [["owner", artist.id, "owner"], ["member", artist.id, "member"], ["viewer", artist.id, "viewer"], ["outsider", other.id, "owner"]]) {
    people[name] = await client.operator.create({ data: { email: `${name}-${suffix}@example.test` } });
    await client.artistMembership.create({ data: { artistId, operatorId: people[name].id, role } });
  }
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: [artist.id, other.id] } } });
    await client.artist.deleteMany({ where: { id: { in: [artist.id, other.id] } } });
    await client.operator.deleteMany({ where: { id: { in: Object.values(people).map((row) => row.id) } } });
    await client.$disconnect();
  });
  const audit = new auditMod.AuditService(prisma);
  const service = new serviceMod.SetupImportService(prisma, audit);
  const controller = new controllerMod.SetupImportController(service, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
  // The session still points at the caller's own band. The header names the band on screen.
  const request = (who) => ({ storyboardSession: { currentArtistId: who === "outsider" ? other.id : artist.id } });
  const save = (body, who = "owner", band = artist.id) => controller.save(body, people[who], request(who), band);
  const current = (who = "owner", band = artist.id) => controller.current(people[who], request(who), band);
  const rows = async (artistId = artist.id) => ({
    profile: await client.artistBookingProfile.findUnique({ where: { artistId } }),
    people: await client.bandMember.findMany({ where: { artistId }, orderBy: { name: "asc" } }),
    venues: await client.venue.findMany({ where: { artistId }, orderBy: { name: "asc" } }),
    shows: await client.bandEvent.findMany({ where: { artistId }, include: { venue: true }, orderBy: [{ startsAt: "asc" }, { title: "asc" }] }),
    audit: await client.auditEvent.findMany({ where: { artistId } }),
    approvals: await client.approvalRequest.count({ where: { artistId } })
  });
  return { client, prisma, artist, other, people, service, save, current, rows };
}

const body = (change = {}) => ({
  requestKey: randomUUID(), expectedProfileVersion: null, timezone: "America/Chicago",
  profile: { bookingPitch: "Example Band plays loud songs.", homeCity: "Tulsa", genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 300 },
  people: [{ name: "Ana Reed", instruments: ["vocals"] }],
  venues: [{ name: "Harbor Hall", city: "Tulsa", region: "OK" }, { name: "Cedar Room", city: "Norman", region: "OK" }],
  shows: [
    { title: "Harbor Hall", day: "2031-03-14", time: "20:00", venue: 0, place: null, notes: null },
    { title: "Cedar Room", day: null, time: null, venue: 1, place: null, notes: null },
    { title: "The Loft", day: "2031-04-02", time: null, venue: null, place: "The Loft", notes: "$10" }
  ],
  ...change
});

test("one confirmation fills the profile, people, venues and shows, and a missing date stays blank", async (t) => {
  const { save, current, rows, other } = await setup(t);
  // Reading the paste and opening the review write nothing.
  parsePastedSetup("Mar 14, 2031 Harbor Hall, Tulsa, OK", { today: "2030-01-01" });
  assert.deepEqual(await current(), { profile: null, profileVersion: null, timezone: null, people: [], venues: [], shows: [] });
  const before = await rows();
  assert.deepEqual([before.profile, before.people, before.venues, before.shows, before.audit], [null, [], [], [], []]);

  const result = await save(body(), "member");
  assert.deepEqual(result, { saved: { profile: 5, people: 1, venues: 2, shows: 3 }, already: { people: 0, venues: 0, shows: 0 }, repeat: false });
  const after = await rows();
  assert.deepEqual([after.profile.homeCity, after.profile.genres, after.profile.targetCapacityMax, after.profile.typicalDraw], ["Tulsa", ["rock"], 300, null]);
  assert.deepEqual(after.people.map(({ name, instruments, active }) => [name, instruments, active]), [["Ana Reed", ["vocals"], true]]);
  const byTitle = Object.fromEntries(after.shows.map((show) => [show.title, show]));
  assert.equal(byTitle["Harbor Hall"].startsAt.toISOString(), "2031-03-15T01:00:00.000Z");
  assert.equal(byTitle["Harbor Hall"].venue.name, "Harbor Hall");
  assert.deepEqual([byTitle["Cedar Room"].startsAt, byTitle["Cedar Room"].productionNotes, byTitle["Cedar Room"].venue.city], [null, null, "Norman"]);
  assert.deepEqual([byTitle["The Loft"].startsAt, byTitle["The Loft"].venueId, byTitle["The Loft"].locationName], [null, null, "The Loft"]);
  assert.equal(byTitle["The Loft"].productionNotes, "Show date: Wed, Apr 2, 2031. Start time not recorded.\n$10");
  assert.ok(after.shows.every((show) => show.status === "draft" && show.type === "gig" && show.guaranteeMinor === null));
  assert.equal(after.approvals, 0);
  assert.equal(after.audit.length, 1);
  assert.equal(after.audit[0].action, "setup.imported");
  assert.doesNotMatch(JSON.stringify(after.audit[0].metadata), /Harbor|Ana|loud|Tulsa/);
  const foreign = await rows(other.id);
  assert.deepEqual([foreign.profile, foreign.people, foreign.venues, foreign.shows, foreign.audit], [null, [], [], [], []]);
});

test("a double tap, a retry and a second paste of the same list each leave one copy", async (t) => {
  const { save, current, rows } = await setup(t);
  const tap = body();
  const answers = await Promise.all([save(tap), save(tap), save(tap)]);
  assert.deepEqual(answers.map((row) => row.saved), Array(3).fill({ profile: 5, people: 1, venues: 2, shows: 3 }));
  assert.deepEqual(answers.map((row) => row.repeat).sort(), [false, true, true]);
  assert.equal((await save(tap)).repeat, true);
  await assert.rejects(() => save({ ...tap, people: [] }), status(409));

  const { profileVersion } = await current();
  const again = await save(body({ expectedProfileVersion: profileVersion, profile: {}, venues: [{ name: " harbor  hall", city: "TULSA", region: null }, tap.venues[1]], people: [{ name: "ana reed", instruments: [] }] }));
  assert.deepEqual(again, { saved: { profile: 0, people: 0, venues: 0, shows: 0 }, already: { people: 1, venues: 2, shows: 3 }, repeat: false });
  // Two people confirming the same list in the same moment.
  const extra = { profile: {}, people: [], venues: [{ name: "The Vault", city: "Dallas", region: "TX" }], shows: [{ title: "The Vault", day: "2031-05-01", time: "21:00", venue: 0, place: null, notes: null }] };
  await Promise.all([save(body(extra), "owner"), save(body(extra), "member")]);
  const after = await rows();
  assert.deepEqual([after.people.length, after.venues.length, after.shows.length], [1, 3, 4]);
});

test("another band's member, a viewer and a bad request change nothing", async (t) => {
  const { save, current, rows, other } = await setup(t);
  await assert.rejects(() => save(body(), "outsider"), status(403));
  await assert.rejects(() => current("outsider"), status(403));
  await assert.rejects(() => save(body(), "viewer"), status(403));
  await assert.rejects(() => current("viewer"), status(403));
  for (const change of [{ artistId: other.id }, { pastedText: "raw" }, { shows: [{ ...body().shows[0], venueId: "foreign" }] }, { shows: [{ ...body().shows[0], status: "confirmed" }] },
    { shows: [{ ...body().shows[0], day: "2031-03-09", time: "02:30" }] }, { profile: { typicalDraw: -1 } }]) {
    await assert.rejects(() => save(body(change)), status(400), JSON.stringify(change));
  }
  for (const band of [undefined, other.id]) {
    const found = await rows(band);
    assert.deepEqual([found.profile, found.people, found.venues, found.shows, found.audit], [null, [], [], [], []]);
  }
});

test("a profile changed since the review is not overwritten, and a failed save leaves nothing behind", async (t) => {
  const { client, prisma, artist, people, save, current, rows } = await setup(t);
  await client.artistBookingProfile.create({ data: { artistId: artist.id, homeCity: "Norman", typicalDraw: 60 } });
  const { profileVersion, profile } = await current();
  assert.deepEqual([profile.homeCity, profile.typicalDraw], ["Norman", 60]);
  await client.artistBookingProfile.update({ where: { artistId: artist.id }, data: { homeCity: "Edmond" } });
  await assert.rejects(() => save(body({ expectedProfileVersion: profileVersion })), status(409));
  await assert.rejects(() => save(body()), status(409));
  let found = await rows();
  assert.deepEqual([found.profile.homeCity, found.people, found.venues, found.shows, found.audit], ["Edmond", [], [], [], []]);

  const broken = new serviceMod.SetupImportService(prisma, { log: async () => { throw new Error("history unavailable"); } });
  const fresh = body({ expectedProfileVersion: (await current()).profileVersion });
  await assert.rejects(() => broken.save(artist.id, fresh, people.owner), /history unavailable/);
  found = await rows();
  assert.deepEqual([found.profile.homeCity, found.people, found.venues, found.shows], ["Edmond", [], [], []]);
  // The same confirmation still works once the fault is gone, and keeps facts it did not name.
  assert.equal((await save(fresh)).repeat, false);
  found = await rows();
  assert.deepEqual([found.profile.homeCity, found.profile.typicalDraw, found.shows.length], ["Tulsa", 60, 3]);
});
