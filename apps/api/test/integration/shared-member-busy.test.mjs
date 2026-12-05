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
async function band(name, owner, members) {
  const artist = await client.artist.create({ data: { name, slug: `smb-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: owner.id, role: "owner" } });
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } }).catch(() => undefined);
  const rows = [];
  for (const member of members) rows.push(await client.bandMember.create({ data: { artistId: artist.id, name: member } }));
  return { id: artist.id, members: rows };
}

test("a shared member's show, hold or time off in the other band is a conflict and closes that night", async () => {
  const owner = await operator();
  const mine = await band("Example One", owner, ["Pat Example", "Lee Example", "Solo Example"]);
  const other = await band("Example Two", owner, ["pat example", "Lee  Example", "Different Person"]);
  // A stranger's band with a same-named member must never count.
  const stranger = await band("Stranger Band", await operator(), ["Solo Example"]);

  await client.bandEvent.create({ data: { artistId: other.id, type: "gig", status: "confirmed", title: "Example Two at Hall", startsAt: new Date("2027-01-16T02:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId: other.id, title: "Example Two hold", stage: "hold", targetDate: new Date("2027-01-22T00:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId: other.id, title: "Example Two offer", stage: "offer", targetDate: new Date("2027-01-23T00:00:00Z") } });
  await client.memberUnavailability.create({ data: { artistId: other.id, bandMemberId: other.members[1].id, startsOn: new Date("2027-01-29T00:00:00Z"), endsOn: new Date("2027-01-30T00:00:00Z") } });
  await client.bandEvent.create({ data: { artistId: stranger.id, type: "gig", status: "confirmed", title: "Stranger show", startsAt: new Date("2027-01-09T02:00:00Z") } });

  const busy = await busyMod.sharedMemberBusy(client, mine.id, ["2027-01-08", "2027-01-15", "2027-01-22", "2027-01-23", "2027-01-29"]);
  assert.deepEqual(busy.map(({ date, kind }) => `${date}:${kind}`), ["2027-01-15:show", "2027-01-22:hold", "2027-01-23:offer", "2027-01-29:time_off"]);
  assert.match(busy[0].label, /Lee Example and Pat Example have a Example Two show/);
  assert.match(busy[3].label, /Lee Example away \(Example Two calendar\)/);
  assert.ok(busy.every((row) => !/Stranger/.test(row.label)), "another account's band never shows");

  const [show] = await conflictsMod.opportunityDatesConflicts(client, mine.id, [{ date: "2027-01-15" }]);
  assert.deepEqual(show.map(({ kind }) => kind), ["show"]);

  // Fridays from Jan 7: the 15th (other band's show), 22nd (hold) and 29th (time off) are closed.
  const open = await openMod.bandOpenDates(client, mine.id, { now: new Date("2027-01-07T18:00:00Z"), timezone: "America/Chicago", weekdays: [5], days: 30, limit: 6 });
  assert.deepEqual(open, ["2027-01-08", "2027-02-05"]);
  const otherOpen = await openMod.bandOpenDates(client, stranger.id, { now: new Date("2027-01-07T18:00:00Z"), timezone: "America/Chicago", weekdays: [5], days: 30, limit: 6 });
  assert.deepEqual(otherOpen, ["2027-01-15", "2027-01-22", "2027-01-29", "2027-02-05"]);
});
