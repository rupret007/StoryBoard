import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { bookingCopyLintViolations, dateSlate } from "@storyboard/shared";

const load = async (file) => {
  const module = await import(`../dist/${file}.js`);
  return module.default ?? module;
};
const [{ DateSlateService }, { DateSlateController }, hold, { approvalActionIsExecutable }, { optedOutVenueIds }, { gigNights }] = await Promise.all([
  load("booking/date-slate.service"), load("booking/date-slate.controller"), load("booking/date-slate-hold"), load("approvals/approval-lifecycle"),
  load("booking/venue-opt-out"), load("booking/gig-nights")
]);

const BAND = "band-a";
const OTHER = "band-b";
const actor = { actorLabel: "member@example.test", actorOperatorId: "member" };
// Friday Dec 4, 2026, noon in Chicago.
const now = new Date("2026-12-04T18:00:00.000Z");
const venueRow = (id, patch = {}) => ({
  artistId: BAND, id, name: `Example ${id}`, city: "Example City", region: "TX", lat: null, lng: null, fitScore: 70,
  programmingMonths: [], doNotContact: false, driveMinutesFromBase: 30, opportunities: [],
  capacity: null, relationshipTier: null, genres: [], bookingProspects: [], events: [], touches: [], ...patch
});

/** A fake client that answers from fixtures and records every query's filter. */
function database({
  venues = [venueRow("hall")], gigs = [], bookings = [], blocks = [], approvals = [], winner = null, deals = [],
  optOuts = [], contacts = [], prospects = [], rules = { maxDriveMinutes: 120, preferredNights: [], regions: [] }
} = {}) {
  const queries = [];
  const table = (name, rows, single = rows) => ({
    findMany: async (args) => { queries.push([name, args.where]); return rows; },
    findUnique: async (args) => { queries.push([name, args.where]); return single; }
  });
  const client = {
    managerSettings: table("managerSettings", { timezone: "America/Chicago" }),
    bandBookingRules: table("bandBookingRules", rules),
    artistBookingProfile: table("artistBookingProfile", null),
    bandEvent: table("bandEvent", gigs),
    bookingOpportunity: table("bookingOpportunity", bookings),
    venue: table("venue", venues),
    memberUnavailability: table("memberUnavailability", blocks),
    memberUnavailabilityRule: table("memberUnavailabilityRule", []),
    approvalRequest: table("approvalRequest", approvals, winner),
    bookingOptOut: table("bookingOptOut", optOuts),
    contact: table("contact", contacts),
    bookingProspect: table("bookingProspect", prospects),
    dealOffer: table("dealOffer", deals)
  };
  return { prisma: { client }, queries };
}

function service(db, created = [], fail = null) {
  const approvals = {
    createMany: async (artistId, specs) => {
      created.push([artistId, specs]);
      if (fail) throw fail;
      return specs.map((spec, index) => ({ id: `approval-${index}`, status: spec.status }));
    }
  };
  return new DateSlateService(db.prisma, approvals);
}
const contactAt = (venueId, email) => ({ email, venueId, venue: { artistId: BAND }, primaryForVenues: [] });

test("every read is scoped to the requested band", async () => {
  const db = database();
  const slate = await service(db).slate(BAND, 2, now);
  assert.ok(slate.entries.length > 0);
  for (const [name, where] of db.queries) {
    const scoped = where.artistId ?? where.artistId_sourceKey?.artistId;
    assert.equal(scoped, BAND, `${name} is read for this band only`);
  }
  assert.deepEqual(db.queries.map(([name]) => name).sort(), [
    "artistBookingProfile", "bandBookingRules", "bandEvent", "bookingOpportunity", "bookingOptOut", "dealOffer", "managerSettings", "memberUnavailability", "memberUnavailabilityRule", "venue"
  ], "with no opt-outs, no contact is read");
  const listed = database({ optOuts: [{ kind: "domain", value: "example.org" }], contacts: [contactAt("hall", "booker@example.com")] });
  await service(listed).slate(BAND, 2, now);
  for (const [name, where] of listed.queries) assert.equal(where.artistId, BAND, `${name} is read for this band only`);
  assert.ok(listed.queries.some(([name]) => name === "contact") && listed.queries.some(([name]) => name === "bookingProspect"));
  assert.equal(slate.timezone, "America/Chicago");
  assert.deepEqual(slate.weekdays, [5, 6]);
  assert.deepEqual(bookingCopyLintViolations(JSON.stringify(slate)), []);
});

test("rows from another band are dropped before ranking, even if a query returned them", async () => {
  const db = database({
    venues: [venueRow("hall"), venueRow("theirs", { artistId: OTHER, fitScore: 100 })],
    gigs: [{ artistId: OTHER, title: "Their show", startsAt: new Date("2026-12-06T02:00:00Z"), timezone: null, venue: null }],
    blocks: [{ artistId: OTHER, startsOn: new Date("2026-12-11T00:00:00Z"), endsOn: new Date("2026-12-11T00:00:00Z"), bandMember: { name: "Their Drummer" } }]
  });
  const slate = await service(db).slate(BAND, 2, now);
  const text = JSON.stringify(slate);
  assert.equal(text.includes("theirs") || text.includes("Their"), false);
  assert.deepEqual(slate.entries.map((row) => row.date), ["2026-12-05", "2026-12-11"], "another band's show and time off do not block this band's nights");
});

test("staging re-checks the pair, then creates one pending, non-executable hold request that sends nothing", async () => {
  const created = [];
  const result = await service(database(), created).stage(BAND, "hall", "2026-12-05", actor, now);
  assert.deepEqual(result, { approvalId: "approval-0", status: "pending", reused: false });
  assert.equal(created.length, 1);
  const [artistId, [spec]] = created[0];
  assert.equal(artistId, BAND);
  assert.equal(spec.actionType, "booking_hold_request");
  assert.equal(spec.status, "pending");
  assert.equal(approvalActionIsExecutable(spec.actionType), false, "approving it can run nothing");
  assert.equal(spec.sourceKey, "date_slate_hold_v1:hall:2026-12-05");
  assert.equal(spec.title, "Hold request · Sat, Dec 5 · Example hall");
  assert.equal(spec.payload.holdPlaced, false);
  assert.equal(spec.payload.sendsNothing, true);
  for (const key of ["drafts", "campaign", "to", "message", "holds"]) assert.equal(key in spec.payload, false, `no ${key} in the payload`);
  assert.doesNotMatch(JSON.stringify(spec.payload), /@/, "no contact address in the request");
  assert.match(spec.payload.nextStep, /Approving re-checks the night and the venue first\.$/);
});

test("staging refuses a night that is no longer good, with the reason, and creates nothing", async () => {
  const created = [];
  const busy = database({ blocks: [{ artistId: BAND, startsOn: new Date("2026-12-05T00:00:00Z"), endsOn: new Date("2026-12-05T00:00:00Z"), bandMember: { name: "Sam" } }] });
  await assert.rejects(service(busy, created).stage(BAND, "hall", "2026-12-05", actor, now), (error) =>
    error.getStatus() === 409 && error.message === "Sam away. Nothing was staged.");
  const held = database({ bookings: [{ artistId: BAND, title: "Held", stage: "hold", targetDate: new Date("2026-12-05T00:00:00Z"), venue: null }] });
  await assert.rejects(service(held, created).stage(BAND, "hall", "2026-12-05", actor, now), /Already held/);
  const closed = database({ venues: [venueRow("hall", { doNotContact: true })] });
  await assert.rejects(service(closed, created).stage(BAND, "hall", "2026-12-05", actor, now), /can't take a hold request/);
  const far = database({ venues: [venueRow("hall", { driveMinutesFromBase: 400 })] });
  await assert.rejects(service(far, created).stage(BAND, "hall", "2026-12-05", actor, now), /400 min drive; your limit is 120/);
  await assert.rejects(service(database(), created).stage(BAND, "theirs", "2026-12-05", actor, now), /can't take a hold request/);
  assert.equal(created.length, 0);
});

test("a waiting request is reused; a rejected or expired one does not block asking again; an approved one does", async () => {
  const created = [];
  const waiting = await service(database({ approvals: [{ id: "a-0", status: "rejected" }, { id: "a-1", status: "pending" }] }), created).stage(BAND, "hall", "2026-12-05", actor, now);
  assert.deepEqual(waiting, { approvalId: "a-1", status: "pending", reused: true });
  assert.equal(created.length, 0);

  const again = database({ approvals: [{ id: "a-2", status: "rejected" }, { id: "a-3", status: "expired" }] });
  assert.equal((await service(again, created).stage(BAND, "hall", "2026-12-05", actor, now)).reused, false);
  assert.equal(created[0][1][0].sourceKey, "date_slate_hold_v1:hall:2026-12-05:r2", "a new attempt key, so the old no stays on record");
  const priorQuery = again.queries.find(([name, where]) => name === "approvalRequest" && where.OR)[1];
  assert.deepEqual(priorQuery, { artistId: BAND, actionType: "booking_hold_request", OR: [{ sourceKey: "date_slate_hold_v1:hall:2026-12-05" }, { sourceKey: { startsWith: "date_slate_hold_v1:hall:2026-12-05:r" } }] });

  for (const status of ["approved", "executed", "failed"]) {
    await assert.rejects(service(database({ approvals: [{ id: "a-4", status }] }), created).stage(BAND, "hall", "2026-12-05", actor, now),
      (error) => error.getStatus() === 409 && error.message === "A hold request for this venue and night was already approved in Approvals.");
  }
  assert.equal(created.length, 1);
});

test("two taps racing on one pair get the same waiting request back, never a raw database error", async () => {
  const unique = Object.assign(new Error("Unique constraint failed on the fields: (`artistId`,`sourceKey`)"), { code: "P2002" });
  const raced = database({ winner: { id: "a-won", status: "pending" } });
  assert.deepEqual(await service(raced, [], unique).stage(BAND, "hall", "2026-12-05", actor, now), { approvalId: "a-won", status: "pending", reused: true });
  const winnerQuery = raced.queries.find(([name, where]) => name === "approvalRequest" && where.artistId_sourceKey)[1];
  assert.deepEqual(winnerQuery, { artistId_sourceKey: { artistId: BAND, sourceKey: "date_slate_hold_v1:hall:2026-12-05" } });
  const intent = new Error("Approval source key is already used for different work");
  assert.equal((await service(database({ winner: { id: "a-won", status: "pending" } }), [], intent).stage(BAND, "hall", "2026-12-05", actor, now)).reused, true);
  await assert.rejects(service(database({ winner: { id: "a-won", status: "rejected" } }), [], unique).stage(BAND, "hall", "2026-12-05", actor, now),
    (error) => error.getStatus() === 409 && /just decided/.test(error.message));
  await assert.rejects(service(database({ winner: null }), [], unique).stage(BAND, "hall", "2026-12-05", actor, now), (error) => error.getStatus() === 409);
  const outage = new Error("connection reset");
  await assert.rejects(service(database(), [], outage).stage(BAND, "hall", "2026-12-05", actor, now), (error) => error === outage, "other failures are not hidden");
});

test("a venue whose contact opted out is hidden and cannot be staged: exact, mixed-case and domain entries", async () => {
  const cases = [
    { optOuts: [{ kind: "email", value: "booker@example.com" }], email: "booker@example.com" },
    { optOuts: [{ kind: "email", value: "booker@example.com" }], email: "  Booker@EXAMPLE.com " },
    { optOuts: [{ kind: "email", value: "booker@example.com" }], email: "booker+shows@example.com" },
    { optOuts: [{ kind: "domain", value: "example.com" }], email: "Someone@Example.COM" },
    { optOuts: [{ kind: "domain", value: "example.com" }], email: "talent@mail.example.com" }
  ];
  for (const { optOuts, email } of cases) {
    for (const link of ["contact", "primary", "prospect"]) {
      const contacts = link === "contact" ? [contactAt("hall", email)]
        : link === "primary" ? [{ email, venueId: null, venue: null, primaryForVenues: [{ id: "hall" }] }] : [];
      const prospects = link === "prospect" ? [{ venueId: "hall", contact: { email } }] : [];
      const db = database({ venues: [venueRow("hall"), venueRow("room")], optOuts, contacts, prospects });
      const slate = await service(db).slate(BAND, 2, now);
      assert.deepEqual([...new Set(slate.entries.map((row) => row.venueId))], ["room"], `${email} via ${link}`);
      assert.equal(slate.counts.hiddenDoNotContact, 1);
      assert.equal(JSON.stringify(slate).includes("Example hall"), false, "never listed, not even as an exclusion");
      const created = [];
      await assert.rejects(service(db, created).stage(BAND, "hall", "2026-12-05", actor, now), (error) =>
        error.getStatus() === 409 && error.message === "This venue can't take a hold request. Nothing was staged.");
      assert.equal(created.length, 0);
    }
  }
  const unrelated = database({ optOuts: [{ kind: "domain", value: "example.com" }], contacts: [contactAt("hall", "booker@example.com.evil.test"), contactAt("hall", "booker@notexample.com")] });
  assert.equal((await service(unrelated).slate(BAND, 2, now)).counts.hiddenDoNotContact, 0, "a lookalike domain is not a match");
});

test("the opt-out lookup keeps only this band's venues and never returns an address", async () => {
  const db = database({
    optOuts: [{ kind: "email", value: "booker@example.com" }],
    contacts: [contactAt("hall", "booker@example.com"), { email: "booker@example.com", venueId: "theirs", venue: { artistId: OTHER }, primaryForVenues: [] }, contactAt("room", null)]
  });
  const ids = await optedOutVenueIds(db.prisma.client, BAND);
  assert.deepEqual([...ids], ["hall"]);
  const none = database();
  assert.equal((await optedOutVenueIds(none.prisma.client, BAND)).size, 0);
  assert.deepEqual(none.queries.map(([name]) => name), ["bookingOptOut"]);
});

test("staging a same-named city in another state refuses the hold and writes nothing", async () => {
  const rules = { maxDriveMinutes: null, preferredNights: [], regions: ["Dallas, TX"] };
  const created = [];
  const georgia = database({ rules, venues: [venueRow("hall", { city: "Dallas", region: "GA" })] });
  await assert.rejects(service(georgia, created).stage(BAND, "hall", "2026-12-05", actor, now), (error) =>
    error.getStatus() === 409 && /outside your regions/.test(error.message) && /Nothing was staged/.test(error.message));
  assert.equal(created.length, 0);
  const texas = database({ rules, venues: [venueRow("hall", { city: "Dallas", region: "TX" })] });
  const staged = await service(texas, created).stage(BAND, "hall", "2026-12-05", actor, now);
  assert.equal(staged.reused, false);
  assert.equal(created.length, 1);
  const elPaso = database({ rules, venues: [venueRow("hall", { city: "El Paso", region: "TX" })] });
  const elPasoCreated = [];
  await assert.rejects(service(elPaso, elPasoCreated).stage(BAND, "hall", "2026-12-05", actor, now), (error) =>
    error.getStatus() === 409 && /outside your regions/.test(error.message) && /Nothing was staged/.test(error.message));
  assert.equal(elPasoCreated.length, 0, "El Paso is not staged from a Dallas, TX region");
  const dentonMd = database({ rules: { ...rules, regions: ["TX", "Denton"] }, venues: [venueRow("hall", { city: "Denton", region: "MD" })] });
  const dentonCreated = [];
  await assert.rejects(service(dentonMd, dentonCreated).stage(BAND, "hall", "2026-12-05", actor, now), (error) =>
    error.getStatus() === 409 && /Nothing was staged/.test(error.message));
  assert.equal(dentonCreated.length, 0, "Denton, MD is not staged from TX plus a bare Denton");
  const georgiaUsa = database({ rules, venues: [venueRow("hall", { city: "Dallas", region: "GA, USA" })] });
  const usaCreated = [];
  await assert.rejects(service(georgiaUsa, usaCreated).stage(BAND, "hall", "2026-12-05", actor, now), (error) =>
    error.getStatus() === 409 && /outside your regions/.test(error.message) && /Nothing was staged/.test(error.message));
  assert.equal(usaCreated.length, 0, "Dallas with region GA, USA is not staged from Dallas, TX");
  assert.deepEqual((await service(georgiaUsa).slate(BAND, 2, now)).entries, []);
  const louisiana = { maxDriveMinutes: null, preferredNights: [], regions: ["LA"] };
  for (const region of ["Greater LA", "East LA"]) {
    const createdLa = [];
    const losAngeles = database({ rules: louisiana, venues: [venueRow("hall", { city: "Los Angeles", region })] });
    await assert.rejects(service(losAngeles, createdLa).stage(BAND, "hall", "2026-12-05", actor, now), (error) =>
      error.getStatus() === 409 && /outside your regions/.test(error.message) && /Nothing was staged/.test(error.message));
    assert.equal(createdLa.length, 0, region);
    assert.deepEqual((await service(losAngeles).slate(BAND, 2, now)).entries, [], region);
  }
  const shreveportCreated = [];
  const shreveport = database({ rules: louisiana, venues: [venueRow("hall", { city: "Shreveport", region: "LA" })] });
  await service(shreveport, shreveportCreated).stage(BAND, "hall", "2026-12-05", actor, now);
  assert.equal(shreveportCreated.length, 1, "a venue whose region is LA still stages");
});

test("with a drive limit and regions set, staging refuses a venue with no drive time or no region", async () => {
  const rules = { maxDriveMinutes: 90, preferredNights: [], regions: ["TX"] };
  const created = [];
  const noDrive = database({ rules, venues: [venueRow("hall", { driveMinutesFromBase: null })] });
  await assert.rejects(service(noDrive, created).stage(BAND, "hall", "2026-12-05", actor, now), (error) =>
    error.getStatus() === 409 && error.message === "Drive time not recorded; your limit is 90 min. Add it in Venues to rank this venue. Nothing was staged.");
  const noRegion = database({ rules, venues: [venueRow("hall", { region: null })] });
  await assert.rejects(service(noRegion, created).stage(BAND, "hall", "2026-12-05", actor, now), /Region not recorded; your regions are TX/);
  assert.equal(created.length, 0);
  assert.deepEqual((await service(noRegion).slate(BAND, 2, now)).entries, []);
});

test("a show that runs past midnight blocks both nights it spans", async () => {
  // 9 pm Friday Dec 11 to 1 am Saturday Dec 12 in Chicago.
  const late = { artistId: BAND, title: "Late show", startsAt: new Date("2026-12-12T03:00:00Z"), endsAt: new Date("2026-12-12T07:00:00Z"), timezone: "America/Chicago", venue: null };
  const slate = await service(database({ gigs: [late] })).slate(BAND, 2, now);
  assert.deepEqual(slate.entries.map((row) => row.date), ["2026-12-05", "2026-12-18"]);
  assert.deepEqual(slate.excluded.map((row) => [row.date, row.reason]), [["2026-12-11", "Already booked"], ["2026-12-12", "Already booked"]]);
  await assert.rejects(service(database({ gigs: [late] })).stage(BAND, "hall", "2026-12-12", actor, now), /Already booked/);
  const atMidnight = { ...late, endsAt: new Date("2026-12-12T06:00:00Z") };
  assert.deepEqual((await service(database({ gigs: [atMidnight] })).slate(BAND, 2, now)).entries.map((row) => row.date), ["2026-12-05", "2026-12-12"], "ending at midnight leaves the next night open");
  assert.deepEqual(gigNights({ startsAt: late.startsAt, endsAt: null, timezone: null }, "America/Chicago"), ["2026-12-11"]);
  assert.deepEqual(gigNights({ startsAt: late.startsAt, endsAt: new Date("2026-12-01T00:00:00Z"), timezone: null }, "America/Chicago"), ["2026-12-11"], "an end before the start is ignored");
  assert.equal(gigNights({ startsAt: late.startsAt, endsAt: new Date("2027-03-01T00:00:00Z"), timezone: "America/Chicago" }, "UTC").length, 7, "capped");
  assert.deepEqual(gigNights({ startsAt: null, endsAt: null }, "UTC"), []);
});

test("the controller lets any role read, needs a member to stage, and trusts only a venue id and a date", async () => {
  const calls = [];
  const slates = { slate: async (...args) => { calls.push(["slate", ...args]); return { entries: [] }; }, stage: async (...args) => { calls.push(["stage", ...args]); return { reused: false }; } };
  const membership = { resolveArtistId: async (operatorId, _session, header) => { assert.equal(operatorId, "op"); return header; } };
  let allowed = false;
  const roles = { assertCanMutateWorkflow: async (operatorId, artistId) => { calls.push(["role", operatorId, artistId]); if (!allowed) throw Object.assign(new Error("Viewer"), { status: 403 }); } };
  const controller = new DateSlateController(slates, membership, roles);
  const operator = { id: "op", email: "op@example.test", name: null };
  await controller.slate({ weeks: "4" }, operator, {}, BAND);
  assert.deepEqual(calls.at(-1), ["slate", BAND, 4]);
  await assert.rejects(controller.slate({ weeks: "13" }, operator, {}, BAND), (error) => error.getStatus() === 400);
  await assert.rejects(controller.stage({ venueId: "hall", date: "2026-12-05" }, operator, {}, BAND), /Viewer/);
  assert.equal(calls.some(([kind]) => kind === "stage"), false, "a viewer stages nothing");
  allowed = true;
  for (const body of [{}, { venueId: "hall" }, { venueId: "hall", date: "Dec 5" }, { venueId: "hall", date: "2026-12-05", score: 99 }]) {
    await assert.rejects(controller.stage(body, operator, {}, BAND), (error) => error.getStatus() === 400);
  }
  await controller.stage({ venueId: "hall", date: "2026-12-05" }, operator, {}, BAND);
  assert.deepEqual(calls.at(-1), ["stage", BAND, "hall", "2026-12-05", { actorLabel: "op@example.test", actorOperatorId: "op" }]);
});

test("the input builder keeps only this band's rows and hides the other band behind a date", () => {
  const input = hold.dateSlateInputFromRows(BAND, {
    today: "2026-12-04", dates: ["2026-12-05", "2026-12-11"], rules: { maxDriveMinutes: 60, regions: ["TX"] },
    venues: [
      { artistId: BAND, id: "mine", name: "Example Mine", city: "Example City", region: "TX", lat: null, lng: null, fitScore: 50, fitSource: "rating", programmingMonths: [], driveMinutesFromBase: 20, doNotContact: false, activeStage: null },
      { artistId: OTHER, id: "theirs", name: "Example Theirs", city: "Example City", region: "TX", lat: null, lng: null, fitScore: 99, fitSource: "rating", programmingMonths: [], driveMinutesFromBase: 5, doNotContact: false, activeStage: null }
    ],
    shows: [{ artistId: OTHER, date: "2026-12-05", state: "booked", title: "Their show", venue: null }],
    away: [{ artistId: OTHER, date: "2026-12-05", name: "Their Drummer" }],
    otherBandDates: ["2026-12-11"]
  });
  assert.deepEqual(input.venues.map((venue) => venue.id), ["mine"]);
  assert.deepEqual(input.taken, []);
  assert.deepEqual(input.memberBusy, [{ date: "2026-12-11", name: "", otherBand: true }]);
  const slate = dateSlate(input);
  assert.deepEqual(slate.entries.map((row) => row.date), ["2026-12-05"]);
  assert.equal(slate.excluded[0].reason, "A member is busy with another band");
});
