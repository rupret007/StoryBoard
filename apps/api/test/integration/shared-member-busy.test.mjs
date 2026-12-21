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
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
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
  assert.deepEqual(await busyMod.sharedMemberTravelBusy(client, solo.id, [{ date: "2027-01-15", city: "Dallas" }], "Austin"), []);
});

test("cross-band travel flags adjacent out-of-town sibling shows and leaks only date and label", async () => {
  const owner = await operator();
  const otherOwner = await operator();
  const mine = await band("Example Three", owner, ["Pat Example", "Lee Example"]);
  const other = await band("Example Four", owner, ["Pat Example", "Different Person"]);
  // A band whose owner only views this account must never surface here.
  const viewed = await band("Viewed Band Two", otherOwner, ["Pat Example"], [[owner, "viewer"]]);
  await client.artistBookingProfile.create({ data: { artistId: mine.id, homeCity: "Austin" } });

  const houstonVenue = await client.venue.create({ data: { artistId: other.id, name: "Example Houston Hall", city: "Houston" } });
  const dallasVenue = await client.venue.create({ data: { artistId: other.id, name: "Example Dallas Hall", city: "Dallas" } });
  const homeVenue = await client.venue.create({ data: { artistId: other.id, name: "Example Austin Hall", city: "Austin" } });
  const viewedVenue = await client.venue.create({ data: { artistId: viewed.id, name: "Viewed Secret Hall", city: "Oklahoma City" } });
  // Sibling-band bookings in different cities on candidate neighbor dates.
  await client.bandEvent.create({ data: { artistId: other.id, type: "gig", status: "confirmed", title: "Example Four at Houston",
    venueId: houstonVenue.id, startsAt: new Date("2027-05-11T02:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId: other.id, title: "Example Four Dallas hold", stage: "hold",
    venueId: dallasVenue.id, targetDate: new Date("2027-05-13T00:00:00Z") } });
  // A sibling offer never blocks and never flags travel either.
  await client.bookingOpportunity.create({ data: { artistId: other.id, title: "Example Four Dallas offer", stage: "offer",
    venueId: dallasVenue.id, targetDate: new Date("2027-05-17T00:00:00Z") } });
  // Same city as the candidate (Houston) → travelBufferProblems returns nothing.
  await client.bandEvent.create({ data: { artistId: other.id, type: "gig", status: "confirmed", title: "Example Four at Houston Two",
    venueId: houstonVenue.id, startsAt: new Date("2027-05-19T02:00:00Z") } });
  // Home-city sibling show never counts: it is not a travel day for anyone.
  await client.bandEvent.create({ data: { artistId: other.id, type: "gig", status: "confirmed", title: "Example Four at Home",
    venueId: homeVenue.id, startsAt: new Date("2027-05-22T02:00:00Z") } });
  // A viewed band's out-of-town show must never surface under cross-band travel.
  await client.bandEvent.create({ data: { artistId: viewed.id, type: "gig", status: "confirmed", title: "Viewed OKC secret",
    venueId: viewedVenue.id, startsAt: new Date("2027-06-02T02:00:00Z") } });

  // The Houston bandEvent at 02:00 UTC lands on local date 2027-05-10 under America/Chicago (UTC-5 in May).
  const inputs = [
    { date: "2027-05-09", city: "Dallas" }, // night before sibling's Houston show → flagged
    { date: "2027-05-11", city: "San Antonio" }, // night after sibling's Houston show → flagged (and night before nothing)
    { date: "2027-05-12", city: "San Antonio" }, // night before sibling's Dallas hold → flagged
    { date: "2027-05-14", city: "San Antonio" }, // night after sibling's Dallas hold → flagged
    { date: "2027-05-10", city: "Houston" }, // same date as sibling's Houston show, same city → not flagged
    { date: "2027-05-21", city: "San Antonio" }, // adjacent to sibling's Austin (home) show → not flagged
    { date: "2027-05-16", city: "San Antonio" }, // adjacent to a sibling offer only → not flagged
    { date: "2027-06-03", city: "Dallas" } // adjacent to a viewed-band show → not flagged
  ];
  const travel = await busyMod.sharedMemberTravelBusy(client, mine.id, inputs, "Austin");
  assert.deepEqual(travel.map(({ date }) => date), ["2027-05-09", "2027-05-11", "2027-05-12", "2027-05-14"]);
  assert.ok(travel.every((row) => row.kind === "travel" && row.label === "Travel day (other band out of town)"),
    "one generic travel line per candidate date");
  const travelJson = JSON.stringify(travel);
  assert.doesNotMatch(travelJson, /Houston|Dallas|Oklahoma|Example Four|Viewed|secret|OKC|Hall/i, "no sibling city, venue, band name or title");

  // Full conflict feed through opportunityDatesConflicts: cross-band travel appears alongside own-band conflicts, same redacted label.
  const conflicts = await conflictsMod.opportunityDatesConflicts(client, mine.id,
    [{ date: "2027-05-09", city: "Dallas" }, { date: "2027-05-10", city: "Houston" }, { date: "2027-06-03", city: "Dallas" }]);
  assert.deepEqual(conflicts.map((list) => list.map(({ label }) => label)),
    [["Travel day (other band out of town)"], ["Busy (other band)"], []]);
  const conflictsJson = JSON.stringify(conflicts);
  assert.doesNotMatch(conflictsJson, /Houston|Dallas|Oklahoma|Example Four|Viewed|secret|OKC|Hall/i, "no sibling detail leaks through the conflict list");
});

test("cross-band travel says nothing without a home city or without a candidate city", async () => {
  const owner = await operator();
  const mine = await band("Example Five", owner, ["Pat Example"]);
  const other = await band("Example Six", owner, ["Pat Example"]);
  const houstonVenue = await client.venue.create({ data: { artistId: other.id, name: "Example Houston Hall", city: "Houston" } });
  await client.bandEvent.create({ data: { artistId: other.id, type: "gig", status: "confirmed", title: "Example Six at Houston",
    venueId: houstonVenue.id, startsAt: new Date("2027-07-11T02:00:00Z") } });
  // No home city → says nothing, even with a known candidate city.
  assert.deepEqual(await busyMod.sharedMemberTravelBusy(client, mine.id, [{ date: "2027-07-10", city: "Dallas" }], null), []);
  // Home city set but candidate city missing → no travel line, since nothing is known about the night.
  await client.artistBookingProfile.create({ data: { artistId: mine.id, homeCity: "Austin" } });
  assert.deepEqual(await busyMod.sharedMemberTravelBusy(client, mine.id, [{ date: "2027-07-10", city: null }], "Austin"), []);
});

test("a sibling hold stops blocking the night and nearby travel at midnight in its own zone", async () => {
  const owner = await operator();
  const mine = await band("Example Chicago Band", owner, ["Pat Example"]);
  const sibling = await band("Example West Coast Band", owner, ["Pat Example"]);
  await client.managerSettings.update({ where: { artistId: sibling.id }, data: { timezone: "America/Los_Angeles" } });
  await client.artistBookingProfile.create({ data: { artistId: mine.id, homeCity: "Austin" } });
  const venue = await client.venue.create({ data: { artistId: sibling.id, name: "Example Room", city: "Houston" } });
  await client.bookingOpportunity.create({ data: {
    artistId: sibling.id, venueId: venue.id, title: "Example hold", stage: "hold",
    targetDate: new Date("2026-11-14T12:00:00Z"), holdExpiresOn: new Date("2026-11-01")
  } });
  const inputs = [{ date: "2026-11-14", city: "Dallas" }, { date: "2026-11-15", city: "Dallas" }];
  const beforeMidnight = await conflictsMod.opportunityDatesConflicts(client, mine.id, inputs, new Date("2026-11-02T07:59:59.999Z"));
  assert.deepEqual(beforeMidnight.map((conflicts) => conflicts.map(({ label }) => label)),
    [["Busy (other band)"], ["Travel day (other band out of town)"]]);
  const atMidnight = await conflictsMod.opportunityDatesConflicts(client, mine.id, inputs, new Date("2026-11-02T08:00:00.000Z"));
  assert.deepEqual(atMidnight, [[], []]);
});
