import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { linkPitch } = createRequire(import.meta.url)("../src/booking/pitch-booking.ts");

test("an unlinked pitch uses the band's one matching venue for the new booking", async () => {
  const artistId = "band";
  const room = { name: "June Hall", city: "Chicago", region: "IL", country: "US" };
  const saved = { id: "saved", artistId, ...room };
  const venues = [saved];
  const prospect = { id: "prospect", artistId, kind: "venue", ...room, venueId: null, opportunityId: null };
  const pitch = { id: "pitch", status: "replied", opportunityId: null, prospect };
  let opportunity;
  const tx = {
    bookingCampaignRecipient: {
      findFirst: async () => pitch,
      update: async ({ data }) => Object.assign(pitch, data)
    },
    $queryRaw: async (_sql, ...values) => {
      assert.deepEqual(values, [artistId, room.name, room.city, room.region, room.country]);
      return [{ id: saved.id, name: saved.name }];
    },
    venue: {
      create: async ({ data }) => {
        const venue = { id: "duplicate", ...data };
        venues.push(venue);
        return venue;
      }
    },
    bookingOpportunity: {
      create: async ({ data }) => {
        opportunity = { id: "booking", ...data };
        return opportunity;
      }
    },
    bookingProspect: { update: async ({ data }) => Object.assign(prospect, data) }
  };

  const { venue } = await linkPitch(tx, artistId, "campaign", pitch.id);

  assert.equal(venues.length, 1);
  assert.equal(venue.id, saved.id);
  assert.equal(opportunity.venueId, saved.id);
  assert.equal(prospect.venueId, saved.id);
  assert.equal(prospect.opportunityId, opportunity.id);
  assert.equal(pitch.opportunityId, opportunity.id);
});
