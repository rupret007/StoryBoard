import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const loadApi = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href); return module.default ?? module; };
const loadShared = (path) =>
  import(pathToFileURL(join(dir, "..", "..", "..", "packages", "shared", "dist", path)).href);

const [prospectsMod, campaignsMod, ticketmasterMod, acquisitionSchemaMod] = await Promise.all([
  loadApi("booking/booking-prospects.service.js"),
  loadApi("booking/booking-campaigns.service.js"),
  loadApi("integrations/adapters/ticketmaster/real-ticketmaster.adapter.js"),
  loadShared("schemas/booking-acquisition.js")
]);

function auditSpy() {
  const events = [];
  return { events, audit: { log: async (event) => events.push(event) } };
}

test("booking profile and campaign templates reject incomplete ranges and unknown variables", () => {
  assert.equal(
    acquisitionSchemaMod.artistBookingProfileSchema.safeParse({
      targetCapacityMin: 100
    }).success,
    false
  );
  assert.equal(
    acquisitionSchemaMod.bookingCampaignCreateSchema.safeParse({
      name: "Fall outreach",
      subjectTemplate: "Hi {{contactName}} {{unknown}}",
      bodyTemplate: "{{bookingPitch}}"
    }).success,
    false
  );
  assert.equal(
    acquisitionSchemaMod.bookingCampaignPrepareApprovalSchema.safeParse({
      recipientIds: ["recipient-a", "recipient-a"]
    }).success,
    false
  );
  assert.equal(
    acquisitionSchemaMod.bookingCampaignPrepareApprovalSchema.safeParse({
      recipientIds: Array.from({ length: 26 }, (_, index) => `recipient-${index}`)
    }).success,
    false
  );
  assert.equal(
    acquisitionSchemaMod.renderBookingTemplate("Hi {{contactName}}", {
      artistName: "The Tests",
      contactName: "Morgan",
      prospectName: "The Room",
      market: "Austin, TX",
      bookingPitch: "A sharp live act.",
      pressKitUrl: ""
    }),
    "Hi Morgan"
  );
  assert.equal(
    acquisitionSchemaMod.bookingMarketSprintCreateSchema.safeParse({
      name: "Austin fall rooms",
      city: "Austin",
      targetDateWindowStart: "2026-09-01T00:00:00.000Z",
      targetDateWindowEnd: "2026-08-01T00:00:00.000Z"
    }).success,
    false
  );
  assert.equal(
    acquisitionSchemaMod.bookingCampaignCreateSchema.safeParse({
      name: "Send batch",
      subjectTemplate: "Hi {{contactName}}",
      bodyTemplate: "{{bookingPitch}}",
      deliveryMode: "send_on_execution",
      unexpected: true
    }).success,
    false
  );
});

test("qualified prospect conversion reuses a venue saved with just name and city", async () => {
  const artistId = "artist-a";
  const room = { name: "The Lantern", city: "Austin" };
  const saved = { id: "saved", artistId, ...room, region: null, country: null };
  const prospect = {
    id: "lead", artistId, kind: "venue", status: "qualified", ...room,
    region: "TX", country: "US", venueId: null, contactId: null, opportunityId: null
  };
  const venues = [saved];
  let opportunity;
  const client = {
    $transaction: async (run) => run(client),
    $executeRawUnsafe: async () => {},
    $queryRaw: async (_sql, ...values) => {
      assert.deepEqual(values, [artistId, room.name, room.city]);
      return venues;
    },
    bookingProspect: {
      findFirst: async () => prospect,
      findMany: async () => [],
      update: async ({ data }) => ({ ...prospect, ...data })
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
    auditEvent: { create: async () => {} }
  };
  const service = new prospectsMod.BookingProspectsService(
    { client }, auditSpy().audit, { assertReady: async () => {} }, null
  );

  const converted = await service.convert(artistId, prospect.id, {});

  assert.equal(venues.length, 1);
  assert.equal(converted.venueId, saved.id);
  assert.equal(opportunity.venueId, saved.id);
});

test("prospects reject cross-artist links and dedupe provider imports", async () => {
  const calls = { creates: 0 };
  const { audit, events } = auditSpy();
  const existing = {
    id: "existing",
    artistId: "artist-a",
    sourceSystem: "ticketmaster",
    sourceRef: "venue:tm-1"
  };
  const service = new prospectsMod.BookingProspectsService(
    {
      client: {
        venue: { findFirst: async ({ where }) => (where.id === "venue-a" ? { id: "venue-a" } : null) },
        contact: { findFirst: async () => null },
        bookingOpportunity: { findFirst: async () => null },
        bookingProspect: {
          findFirst: async ({ where }) =>
            where.sourceSystem === "ticketmaster" && where.sourceRef === "venue:tm-1"
              ? existing
              : null,
          create: async ({ data }) => {
            calls.creates += 1;
            return { id: "new", ...data };
          }
        }
      }
    },
    audit,
    { assertReady: async () => ({}) },
    { resolveForArtist: async () => ({ ticketmaster: { mode: "mock" } }) }
  );

  await assert.rejects(
    () =>
      service.create("artist-a", {
        kind: "venue",
        name: "Foreign room",
        city: "Elsewhere",
        venueId: "venue-b"
      }),
    (error) => error?.getStatus?.() === 404 && error?.message === "Venue not found"
  );
  assert.equal(calls.creates, 0);
  assert.equal(events.length, 0);

  const duplicate = await service.create("artist-a", {
    kind: "venue",
    name: "Imported room",
    city: "Austin",
    sourceSystem: "ticketmaster",
    sourceRef: "venue:tm-1"
  });
  assert.equal(duplicate.id, "existing");
  assert.equal(calls.creates, 0);
  assert.equal(events.length, 0);
});

test("prospect buyer contact action links owned contacts or creates one atomically", async () => {
  const auditEvents = [];
  const calls = { contactCreates: 0, prospectUpdates: 0 };
  const tx = {
    bookingProspect: {
      findFirst: async () => ({ id: "prospect-a", artistId: "artist-a" }),
      update: async ({ data }) => {
        calls.prospectUpdates += 1;
        return {
          id: "prospect-a",
          artistId: "artist-a",
          contactId: data.contactId,
          contact: { id: data.contactId, fullName: "Buyer", email: "buyer@test.invalid" }
        };
      }
    },
    contact: {
      findFirst: async ({ where }) =>
        where.id === "contact-a" && where.artistId === "artist-a"
          ? { id: "contact-a" }
          : null,
      create: async ({ data }) => {
        calls.contactCreates += 1;
        return { id: "contact-new", ...data };
      }
    },
    auditEvent: { create: async ({ data }) => auditEvents.push(data) }
  };
  const service = new prospectsMod.BookingProspectsService(
    { client: { $transaction: async (fn) => fn(tx) } },
    { log: async () => undefined },
    { assertReady: async () => ({}) },
    { resolveForArtist: async () => ({ ticketmaster: { mode: "mock" } }) }
  );

  await assert.rejects(
    () => service.attachContact("artist-a", "prospect-a", { contactId: "contact-b" }),
    (error) => error?.getStatus?.() === 404 && error?.message === "Contact not found"
  );
  assert.equal(calls.prospectUpdates, 0);
  assert.equal(auditEvents.length, 0);

  const existing = await service.attachContact("artist-a", "prospect-a", {
    contactId: "contact-a"
  });
  assert.equal(existing.created, false);
  assert.equal(existing.prospect.contactId, "contact-a");

  const created = await service.attachContact("artist-a", "prospect-a", {
    contact: { fullName: "New Buyer", email: "new@test.invalid" }
  });
  assert.equal(created.created, true);
  assert.equal(created.prospect.contactId, "contact-new");
  assert.equal(calls.contactCreates, 1);
  assert.equal(calls.prospectUpdates, 2);
  assert.equal(
    auditEvents.filter((event) => event.action === "booking_prospect.contact_linked").length,
    2
  );
});

test("campaign recipient additions serialize the 25-recipient limit", async () => {
  const recipients = Array.from({ length: 24 }, (_, index) => ({
    id: `existing-${index}`
  }));
  const auditEvents = [];
  const rowLockCalls = [];
  let transactionTail = Promise.resolve();
  const tx = {
    $queryRaw: async (_query, campaignId, artistId) => {
      rowLockCalls.push({ campaignId, artistId });
      return [{ id: campaignId }];
    },
    bookingCampaign: {
      findFirst: async () => ({
        status: "draft",
        approvalRequestId: null,
        _count: { recipients: recipients.length }
      })
    },
    bookingProspect: {
      findFirst: async ({ where }) => ({
        id: where.id,
        artistId: "artist-a",
        status: "qualified",
        contactId: null,
        opportunityId: null
      })
    },
    bookingCampaignRecipient: {
      create: async ({ data }) => {
        const recipient = {
          id: `recipient-${recipients.length + 1}`,
          ...data
        };
        recipients.push(recipient);
        return recipient;
      }
    }
  };
  const client = {
    $transaction: async (callback) => {
      let release;
      const previous = transactionTail;
      transactionTail = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await callback(tx);
      } finally {
        release();
      }
    }
  };
  const service = new campaignsMod.BookingCampaignsService(
    { client },
    {
      log: async (event, auditClient) => {
        assert.equal(auditClient, tx);
        auditEvents.push(event);
      }
    },
    { assertReady: async () => ({}) },
    {}
  );

  const results = await Promise.allSettled([
    service.addRecipient("artist-a", "campaign-a", {
      prospectId: "prospect-a"
    }),
    service.addRecipient("artist-a", "campaign-a", {
      prospectId: "prospect-b"
    })
  ]);

  assert.equal(
    results.filter(({ status }) => status === "fulfilled").length,
    1,
    results
      .map((result) =>
        result.status === "fulfilled"
          ? "fulfilled"
          : `rejected: ${result.reason?.message ?? String(result.reason)}`
      )
      .join("; ")
  );
  const rejected = results.find(({ status }) => status === "rejected");
  assert.equal(rejected?.reason?.getStatus?.(), 400);
  assert.equal(rejected?.reason?.message, "A campaign may contain at most 25 recipients");
  assert.equal(recipients.length, 25);
  assert.equal(auditEvents.length, 1);
  assert.deepEqual(rowLockCalls, [
    { campaignId: "campaign-a", artistId: "artist-a" },
    { campaignId: "campaign-a", artistId: "artist-a" }
  ]);
});

test("discovery is manual-only when Ticketmaster is not configured", async () => {
  const service = new prospectsMod.BookingProspectsService(
    { client: {} },
    { log: async () => undefined },
    { assertReady: async () => ({}) },
    { resolveForArtist: async () => ({ ticketmaster: { mode: "mock" } }) }
  );
  const result = await service.discover("artist-a", { city: "Austin" });
  assert.equal(result.mode, "manual");
  assert.equal(result.signals.length, 0);
  assert.match(result.reason, /no synthetic leads/i);
});

test("Ticketmaster market normalization is bounded and city-first", async () => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requests.push(new URL(String(url)));
    const isVenue = String(url).includes("venues.json");
    return new Response(
      JSON.stringify({
        _embedded: isVenue
          ? {
              venues: [
                {
                  id: "v1",
                  name: "The Room",
                  city: { name: "Austin" },
                  state: { stateCode: "TX" },
                  country: { countryCode: "US" },
                  capacity: 450,
                  url: "https://example.test/room"
                }
              ]
            }
          : {
              events: [
                {
                  id: "e1",
                  name: "Useful Festival",
                  dates: { start: { localDate: "2026-09-01" } },
                  _embedded: {
                    venues: [
                      {
                        name: "The Park",
                        city: { name: "Austin" },
                        state: { stateCode: "TX" },
                        country: { countryCode: "US" }
                      }
                    ]
                  }
                }
              ]
            }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  try {
    const adapter = new ticketmasterMod.RealTicketmasterAdapter("test-key");
    const result = await adapter.searchMarket({
      city: "Austin",
      region: "TX",
      country: "US",
      keyword: "indie",
      size: 100
    });
    assert.equal(result.venues[0].capacity, 450);
    assert.equal(result.events[0].venueName, "The Park");
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.searchParams.get("city"), "Austin");
      assert.equal(request.searchParams.get("stateCode"), "TX");
      assert.equal(request.searchParams.get("size"), "20");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
