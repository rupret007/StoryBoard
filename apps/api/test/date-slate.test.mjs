import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { bookingCopyLintViolations, dateSlate } from "@storyboard/shared";

const load = async (file) => {
  const module = await import(`../dist/${file}.js`);
  return module.default ?? module;
};
const [{ DateSlateService }, { DateSlateController }, hold, { approvalActionIsExecutable }] = await Promise.all([
  load("booking/date-slate.service"), load("booking/date-slate.controller"), load("booking/date-slate-hold"), load("approvals/approval-lifecycle")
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
function database({ venues = [venueRow("hall")], gigs = [], bookings = [], blocks = [], approval = null } = {}) {
  const queries = [];
  const table = (name, rows) => ({
    findMany: async (args) => { queries.push([name, args.where]); return rows; },
    findUnique: async (args) => { queries.push([name, args.where]); return typeof rows === "function" ? rows(args) : rows; }
  });
  const client = {
    managerSettings: table("managerSettings", { timezone: "America/Chicago" }),
    bandBookingRules: table("bandBookingRules", { maxDriveMinutes: 120, preferredNights: [], regions: [] }),
    artistBookingProfile: table("artistBookingProfile", null),
    bandEvent: table("bandEvent", gigs),
    bookingOpportunity: table("bookingOpportunity", bookings),
    venue: table("venue", venues),
    memberUnavailability: table("memberUnavailability", blocks),
    memberUnavailabilityRule: table("memberUnavailabilityRule", []),
    approvalRequest: table("approvalRequest", approval)
  };
  return { prisma: { client }, queries };
}

function service(db, created = []) {
  const approvals = { createMany: async (artistId, specs) => { created.push([artistId, specs]); return specs.map((spec, index) => ({ id: `approval-${index}`, status: spec.status })); } };
  return new DateSlateService(db.prisma, approvals);
}

test("every read is scoped to the requested band", async () => {
  const db = database();
  const slate = await service(db).slate(BAND, 2, now);
  assert.ok(slate.entries.length > 0);
  for (const [name, where] of db.queries) {
    const scoped = where.artistId ?? where.artistId_sourceKey?.artistId;
    assert.equal(scoped, BAND, `${name} is read for this band only`);
  }
  assert.deepEqual(db.queries.map(([name]) => name).sort(), [
    "artistBookingProfile", "bandBookingRules", "bandEvent", "bookingOpportunity", "managerSettings", "memberUnavailability", "memberUnavailabilityRule", "venue"
  ]);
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

test("a waiting request is reused; a decided one is not staged again", async () => {
  const created = [];
  const waiting = await service(database({ approval: { id: "a-1", status: "pending" } }), created).stage(BAND, "hall", "2026-12-05", actor, now);
  assert.deepEqual(waiting, { approvalId: "a-1", status: "pending", reused: true });
  await assert.rejects(service(database({ approval: { id: "a-2", status: "rejected" } }), created).stage(BAND, "hall", "2026-12-05", actor, now),
    (error) => error.getStatus() === 409 && /already decided in Approvals/.test(error.message));
  assert.equal(created.length, 0);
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
