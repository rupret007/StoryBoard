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
const [prismaMod, busyMod, conflictsMod, openMod] = await Promise.all([
  load("lib/prisma.js"), load("booking/shared-member-busy.js"), load("booking/opportunity-conflicts.js"), load("booking/open-dates.js")
]);
const client = prismaMod.createPrismaClient();
const created = { artists: [], operators: [] };
after(async () => {
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

async function operator() {
  const row = await client.operator.create({ data: { email: `owner-${randomUUID().slice(0, 8)}@example.com`, name: "Example owner" } });
  created.operators.push(row.id);
  return row;
}
async function band(name, owner, members, alsoIn = []) {
  const artist = await client.artist.create({ data: { name, slug: `smb-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: owner.id, role: "owner" } });
  for (const [operator, role] of alsoIn) await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role } });
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } }).catch(() => undefined);
  const rows = [];
  for (const member of members) rows.push(await client.bandMember.create({ data: { artistId: artist.id, name: member } }));
  return { id: artist.id, members: rows };
}

test("only the same owner's bands count, name matches stay inside them, and nothing about the other band is returned", async () => {
  const owner = await operator();
  const otherOwner = await operator();
  const mine = await band("Example One", owner, ["Pat Example", "Lee Example", "Solo Example"]);
  const other = await band("Example Two", owner, ["pat example", "Lee  Example", "Different Person"]);
  // Our owner is only a viewer here; its same-named member is someone else's record and must never match.
  const viewed = await band("Viewed Band", otherOwner, ["Pat Example"], [[owner, "viewer"]]);
  // Another owner's band with a same-named member, where our owner is a plain member, must not count either.
  const membered = await band("Member Band", otherOwner, ["Lee Example"], [[owner, "member"]]);
  // A stranger's band with a same-named member must never count.
  const stranger = await band("Stranger Band", await operator(), ["Solo Example"]);

  await client.bandEvent.create({ data: { artistId: other.id, type: "gig", status: "confirmed", title: "Example Two at Hall", startsAt: new Date("2027-01-16T02:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId: other.id, title: "Example Two hold", stage: "hold", targetDate: new Date("2027-01-22T00:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId: other.id, title: "Example Two offer", stage: "offer", targetDate: new Date("2027-01-23T00:00:00Z") } });
  await client.memberUnavailability.create({ data: { artistId: other.id, bandMemberId: other.members[1].id, startsOn: new Date("2027-01-29T00:00:00Z"), endsOn: new Date("2027-01-30T00:00:00Z") } });
  await client.bandEvent.create({ data: { artistId: viewed.id, type: "gig", status: "confirmed", title: "Viewed secret show", startsAt: new Date("2027-02-06T02:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId: membered.id, title: "Member secret hold", stage: "hold", targetDate: new Date("2027-01-08T00:00:00Z") } });
  await client.bandEvent.create({ data: { artistId: stranger.id, type: "gig", status: "confirmed", title: "Stranger show", startsAt: new Date("2027-01-09T02:00:00Z") } });

  const busy = await busyMod.sharedMemberBusy(client, mine.id, ["2027-01-08", "2027-01-15", "2027-01-22", "2027-01-23", "2027-01-29", "2027-02-05"]);
  // Show, hold and time off in the same owner's band; the offer never blocks; viewer, member and stranger bands are ignored.
  assert.deepEqual(busy.map(({ date }) => date), ["2027-01-15", "2027-01-22", "2027-01-29"]);
  assert.ok(busy.every((row) => row.label === "Busy (other band)" && row.kind === "show"), "one generic line per night");

  const conflicts = await conflictsMod.opportunityDatesConflicts(client, mine.id, [{ date: "2027-01-15" }, { date: "2027-01-29" }, { date: "2027-01-08" }, { date: "2027-02-05" }]);
  assert.deepEqual(conflicts.map((list) => list.map(({ label }) => label)), [["Busy (other band)"], ["Busy (other band)"], [], []]);
  const json = JSON.stringify({ busy, conflicts });
  assert.doesNotMatch(json, /Example Two|Hall|hold|offer|Lee|Pat|Viewed|Member|Stranger|secret/i, "no other-band titles, names, members or booking kinds");

  // Fridays from Jan 7: the 15th, 22nd and 29th are closed by the same owner's band; Jan 8 and Feb 5 stay open.
  const open = await openMod.bandOpenDates(client, mine.id, { now: new Date("2027-01-07T18:00:00Z"), timezone: "America/Chicago", weekdays: [5], days: 30, limit: 6 });
  assert.deepEqual(open, ["2027-01-08", "2027-02-05"]);
  const strangerOpen = await openMod.bandOpenDates(client, stranger.id, { now: new Date("2027-01-07T18:00:00Z"), timezone: "America/Chicago", weekdays: [5], days: 30, limit: 6 });
  assert.deepEqual(strangerOpen, ["2027-01-15", "2027-01-22", "2027-01-29", "2027-02-05"]);
});

test("a band whose owner owns no other band gets no cross-band check", async () => {
  const owner = await operator();
  const solo = await band("Solo Band", owner, ["Pat Example"]);
  assert.deepEqual(await busyMod.sharedMemberBusy(client, solo.id, ["2027-01-15"]), []);
});
