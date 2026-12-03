import assert from "node:assert/strict";
import test from "node:test";
import conflictModule from "../dist/booking/opportunity-conflicts.js";

const { opportunityDateConflicts, opportunityDatesConflicts } = conflictModule;
const artistId = "test-band";
const date = "2032-06-05";
const startsOn = new Date(date);
const player = (id, name, active = true) => ({ bandMemberId: id, bandMember: { name, active }, note: "Example private note" });

test("booking date conflicts include local gigs, holds, offers, confirmed dates and active players away", async () => {
  const localShow = (id, title, extra = {}) => ({
    id, title, startsAt: new Date("2032-06-06T06:30Z"), timezone: "America/Los_Angeles", ...extra
  });
  const shows = [
    localShow("show", "Example Hall show"),
    localShow("fallback", "Example Room show", { timezone: null }),
    localShow("utc", "Example UTC show", { timezone: "UTC" }),
    localShow("linked", "Example linked show", { opportunityId: "self" }),
    localShow("excluded", "Example excluded show")
  ];
  const opportunities = [
    ["self", "Example self", "hold"], ["held", "Example Hall", "hold"],
    ["offered", "Example Club", "offer"], ["confirmed", "Example Room", "confirmed"]
  ].map(([id, title, stage]) => ({ id, title, stage, targetDate: new Date(`${date}T22:00Z`) }));
  const blocks = [
    player("a", "Example Player"), player("inactive", "Example Inactive", false)
  ].map((row) => ({ ...row, startsOn, endsOn: startsOn }));
  const rules = [player("a", "Example Player"), player("b", "Example Drummer")].map((row) => ({
    ...row, id: row.bandMemberId, startsOn, untilOn: null, weekday: 6, frequency: "weekly"
  }));
  const queries = [];
  const rows = (fixture) => async ({ where }) => {
    queries.push(where);
    assert.equal(where.artistId, artistId);
    return where.bandMember ? fixture.filter((row) => row.bandMember.active === where.bandMember.active) : fixture;
  };
  const db = {
    bandEvent: { findMany: rows(shows) }, bookingOpportunity: { findMany: rows(opportunities) },
    memberUnavailability: { findMany: rows(blocks) }, memberUnavailabilityRule: { findMany: rows(rules) },
    managerSettings: { findUnique: async ({ where }) => {
      assert.deepEqual(where, { artistId });
      return { timezone: "Pacific/Honolulu" };
    } }
  };
  const input = { date, excludeOpportunityId: "self", excludeEventId: "excluded" };
  const expected = [
    { kind: "show", label: "Example Hall show", href: "/operations/events/show" },
    { kind: "show", label: "Example Room show", href: "/operations/events/fallback" },
    { kind: "hold", label: "Example Hall (hold)", href: "/booking" },
    { kind: "offer", label: "Example Club (offer)", href: "/booking" },
    { kind: "offer", label: "Example Room (confirmed)", href: "/booking" },
    { kind: "time_off", label: "Example Player away", href: "/calendar" },
    { kind: "time_off", label: "Example Drummer away", href: "/calendar" }
  ];
  assert.deepEqual(await opportunityDateConflicts(db, artistId, input), expected);
  queries.length = 0;
  const [same, next] = await opportunityDatesConflicts(db, artistId, [input, { date: "2032-06-06" }]);
  assert.deepEqual(same, expected);
  assert.deepEqual(next, [{ kind: "show", label: "Example UTC show", href: "/operations/events/utc" }]);
  assert.equal(queries.length, 4);
  assert.equal(queries[0].OR.length, 2);
});
