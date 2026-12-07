import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};
const { assertOutboundStillContactable } = await load("booking/venue-do-not-contact.js");

function tx({ opportunities = [], recipients = [], venues = [], optOuts = [], reply = null } = {}) {
  return {
    bookingReply: { findFirst: async () => reply },
    bookingOpportunity: { findMany: async () => opportunities },
    bookingCampaignRecipient: { findMany: async () => recipients },
    venue: { findMany: async () => venues },
    bookingOptOut: { findMany: async () => optOuts }
  };
}

const openPitch = {
  artistId: "artist-1",
  approval: { opportunityId: "opp-1", payload: {} },
  outbound: { drafts: [{ message: { to: "booker@example.test" } }] }
};

test("a first-pitch execute refuses when the linked booking is closed, and nothing is treated as sent", async () => {
  await assert.rejects(
    () => assertOutboundStillContactable(
      tx({ opportunities: [{ venueId: "venue-1", stage: "closed" }] }),
      openPitch.artistId,
      openPitch.approval,
      openPitch.outbound
    ),
    (error) => error.getStatus() === 400 && /closed/.test(error.message) && /Nothing was sent/.test(error.message)
  );
});

test("a first-pitch execute still runs the contactable check when the booking is open", async () => {
  await assertOutboundStillContactable(
    tx({ opportunities: [{ venueId: "venue-1", stage: "outreach" }] }),
    openPitch.artistId,
    openPitch.approval,
    openPitch.outbound
  );
});

test("a campaign pitch execute refuses when a recipient's booking is closed", async () => {
  await assert.rejects(
    () => assertOutboundStillContactable(
      tx({
        opportunities: [{ venueId: "venue-1", stage: "closed" }],
        recipients: [{ opportunityId: "opp-2", prospect: { opportunityId: null } }]
      }),
      "artist-1",
      { opportunityId: null, payload: {} },
      {
        drafts: [{ message: { to: "booker@example.test" } }],
        campaign: { recipients: [{ recipientId: "r1" }] }
      }
    ),
    (error) => error.getStatus() === 400 && /closed/.test(error.message) && /Nothing was sent/.test(error.message)
  );
});
