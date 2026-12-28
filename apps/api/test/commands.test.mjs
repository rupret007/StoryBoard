import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { isolatedGuardrails } from "./guardrail-store.mjs";

const dir = dirname(fileURLToPath(import.meta.url));
const loadApi = async (path) => {
  const module = await import(
    pathToFileURL(join(dir, "..", "dist", path)).href
  );
  return module.default ?? module;
};
const loadShared = (path) =>
  import(
    pathToFileURL(
      join(dir, "..", "..", "..", "packages", "shared", "dist", path)
    ).href
  );

const [commandsMod, commandSchemaMod] = await Promise.all([
  loadApi("commands/commands.service.js"),
  loadShared("schemas/command-execute.js")
]);

function makeAdapters(calls, modes = {}) {
  const passive = { mode: "mock" };
  const bandsintownMode = modes.bandsintown ?? "real";
  const ticketmasterMode = modes.ticketmaster ?? "mock";
  return {
    gmail: passive,
    calendar: passive,
    drive: passive,
    youtube: passive,
    spotify: passive,
    bandsintown: {
      mode: bandsintownMode,
      resolveArtist: async (name) => {
        calls.resolved.push(name);
        return { id: "bit-owned", name };
      },
      listUpcomingEvents: async (name) => {
        calls.events.push(name);
        return [{ id: "real-bit-e1", title: `${name} — recorded date`, venueName: "Owned Room" }];
      }
    },
    ticketmaster: {
      mode: ticketmasterMode,
      searchVenues: async (city) => {
        calls.venueCities.push(city);
        return [{ id: "tm-venue-1", name: `TM ${city} Arena (mock)`, city }];
      },
      searchEvents: async (city) => {
        calls.eventCities.push(city);
        return [{ id: "tm-event-1", name: `${city} Mock Showcase` }];
      }
    }
  };
}

function makeService(calls, modes) {
  const adapters = makeAdapters(calls, modes);
  return new commandsMod.CommandsService(
    {
      client: {
        artist: {
          findUniqueOrThrow: async ({ where }) => {
            assert.equal(where.id, "artist-a");
            return { id: "artist-a", name: "Owned Band" };
          }
        },
        commandRun: {
          create: async ({ data }) => {
            calls.commandRuns += 1;
            return { id: "command-a", ...data };
          }
        }
      }
    },
    {
      log: async () => {
        calls.audits += 1;
      }
    },
    {},
    {},
    { resolveForArtist: async () => adapters },
    {}
  );
}

test("booking-intel payload rejects arbitrary artist lookup", async () => {
  assert.equal(
    commandSchemaMod.researchBookingIntelPayloadSchema.safeParse({
      artistName: "Another Artist"
    }).success,
    false
  );
  assert.equal(
    commandSchemaMod.researchBookingIntelPayloadSchema.safeParse({
      radiusKm: 100
    }).success,
    false
  );

  const calls = {
    resolved: [],
    events: [],
    venueCities: [],
    eventCities: [],
    commandRuns: 0,
    audits: 0
  };
  const service = makeService(calls);
  await assert.rejects(
    () =>
      service.execute(
        "artist-a",
        {
          intent: "research_booking_intel",
          payload: { artistName: "Another Artist" }
        },
        "operator@test.invalid",
        "operator-a"
      ),
    (error) => error?.getStatus?.() === 400
  );
  assert.deepEqual(calls.resolved, []);
  assert.deepEqual(calls.events, []);
  assert.equal(calls.commandRuns, 0);
  assert.equal(calls.audits, 0);
});

test("booking intel uses only the active artist for Bandsintown context", async () => {
  const calls = {
    resolved: [],
    events: [],
    venueCities: [],
    eventCities: [],
    commandRuns: 0,
    audits: 0
  };
  const service = makeService(calls);
  const result = await service.execute(
    "artist-a",
    {
      intent: "research_booking_intel",
      payload: { city: "Austin" }
    },
    "operator@test.invalid",
    "operator-a"
  );

  assert.deepEqual(calls.resolved, ["Owned Band"]);
  assert.deepEqual(calls.events, ["Owned Band"]);
  assert.deepEqual(calls.venueCities, []);
  assert.deepEqual(calls.eventCities, []);
  assert.equal(result.result.city, "Austin");
  assert.equal(result.result.mode, "manual");
  assert.deepEqual(result.result.ticketmasterVenues, []);
  assert.deepEqual(result.result.ticketmasterEvents, []);
  assert.match(result.result.note, /active BandDuder artist/i);
  assert.match(result.result.note, /no synthetic market leads/i);
  assert.equal(calls.commandRuns, 1);
  assert.equal(calls.audits, 1);
});

test("booking intel does not invent mock Ticketmaster or Bandsintown rows", async () => {
  const calls = {
    resolved: [],
    events: [],
    venueCities: [],
    eventCities: [],
    commandRuns: 0,
    audits: 0
  };
  const service = makeService(calls, { bandsintown: "mock", ticketmaster: "mock" });
  const result = await service.execute(
    "artist-a",
    {
      intent: "research_booking_intel",
      payload: { city: "Austin" }
    },
    "operator@test.invalid",
    "operator-a"
  );

  assert.deepEqual(calls.resolved, []);
  assert.deepEqual(calls.events, []);
  assert.deepEqual(calls.venueCities, []);
  assert.deepEqual(calls.eventCities, []);
  assert.equal(result.result.mode, "manual");
  assert.equal(result.result.bandsintownArtist, null);
  assert.deepEqual(result.result.bandsintownUpcomingEvents, []);
  assert.deepEqual(result.result.ticketmasterVenues, []);
  assert.deepEqual(result.result.ticketmasterEvents, []);
  assert.match(result.result.note, /no synthetic artist tour dates/i);
  assert.match(result.result.note, /no synthetic market leads/i);
});

test("booking intel searches Ticketmaster only when the real adapter is configured", async () => {
  const calls = {
    resolved: [],
    events: [],
    venueCities: [],
    eventCities: [],
    commandRuns: 0,
    audits: 0
  };
  const service = makeService(calls, { bandsintown: "real", ticketmaster: "real" });
  const result = await service.execute(
    "artist-a",
    {
      intent: "research_booking_intel",
      payload: { city: "Austin" }
    },
    "operator@test.invalid",
    "operator-a"
  );

  assert.deepEqual(calls.venueCities, ["Austin"]);
  assert.deepEqual(calls.eventCities, ["Austin"]);
  assert.equal(result.result.mode, "ticketmaster");
  assert.equal(result.result.ticketmasterVenues.length, 1);
  assert.match(result.result.note, /requested city/i);
});

function makeOutreachService(venues, contacts) {
  const calls = { resolved: [], events: [], venueCities: [], eventCities: [], commandRuns: 0, audits: 0 };
  const approvalsCreated = [];
  const draftEvents = [];
  const service = new commandsMod.CommandsService(
    {
      client: {
        $transaction(work) { return work(this); },
        $executeRaw: async () => 1,
        bookingOptOut: { findMany: async () => [] },
        venue: { findMany: async ({ skip = 0, take = venues.length }) => venues.slice(skip, skip + take).map(venue => ({
          ...venue, contacts: contacts.filter(c => c.venueId === venue.id)
        })) },
        approvalRequest: {
          findMany: async ({ where }) => {
            assert.equal(where.artistId, "artist-a");
            assert.equal(where.actionType, "outbound_email_batch");
            assert.equal(where.status, "pending");
            assert.deepEqual(where.payload, { path: ["proposedInCommand"], equals: true });
            return approvalsCreated.filter(row => row.status === "pending");
          }
        },
        contact: {
          findFirst: async ({ where }) => contacts.find((c) => c.venueId === where.venueId) ?? null,
          findMany: async ({ where }) => contacts.filter((c) => c.venueId === where.venueId)
        },
        commandRun: { create: async ({ data }) => ({ id: "run-1", ...data }) }
      }
    },
    { log: async () => { calls.audits += 1; } },
    {
      create: async (artistId, input) => { approvalsCreated.push({ artistId, ...input }); return { id: "approval-1" }; },
      async createMany(artistId, inputs, { collectCreatedIds }) {
        const rows = await Promise.all(inputs.map(input => this.create(artistId, input)));
        collectCreatedIds.push(...rows.map(row => row.id));
        return rows;
      },
      notifyCreatedApprovals: () => {},
      recordFirstDraft: (...args) => draftEvents.push(args)
    },
    {},
    { resolveForArtist: async () => makeAdapters(calls) },
    {}
  );
  return { service, approvalsCreated, draftEvents };
}

test("venue outreach never addresses a made-up email and makes no request when no venue has a contact", async () => {
  const shared = await loadShared("manager-assistant.js");

  const mixed = makeOutreachService(
    [
      { id: "venue-none", name: "The Blue Room" },
      { id: "venue-real", name: "Example Hall" }
    ],
    [{ venueId: "venue-real", email: "booking@example-hall.test" }]
  );
  const withContact = await mixed.service.execute(
    "artist-a",
    { intent: "draft_venue_outreach", dryRun: true },
    "operator@test.invalid",
    "operator-a"
  );
  assert.doesNotMatch(JSON.stringify(withContact.result), /venue\.mock/);
  assert.deepEqual(
    withContact.result.draftPreviews.map((d) => d.venueId),
    ["venue-real"]
  );
  assert.deepEqual(mixed.approvalsCreated[0].payload.drafts, [
    {
      venueId: "venue-real",
      message: {
        to: "booking@example-hall.test",
        subject: "Show inquiry for Example Hall",
        body: withContact.result.draftPreviews[0].preview.split("\n\n").slice(1).join("\n\n")
      }
    }
  ]);
  assert.deepEqual(mixed.draftEvents, [["artist-a", "first_booking_draft", "operator-a"]]);
  const shown = shared.presentCommandResult(withContact);
  assert.match(shown.answer, /Example Hall/);
  assert.ok(shown.answer.indexOf("Example Hall") < shown.answer.indexOf("Nothing is emailed"), shown.answer);
  assert.match(shown.answer, /The Blue Room/);
  assert.match(shown.answer, /Contacts/);
  assert.ok(
    shown.records.some(
      (r) => r.label === "Add a contact for The Blue Room" && r.href === "/contacts?venue=venue-none"
    ),
    JSON.stringify(shown.records)
  );
});

test("venue outreach names every venue with missing or invalid contact emails without requesting approval", async () => {
  const shared = await loadShared("manager-assistant.js");
  const { service, approvalsCreated } = makeOutreachService(
    [
      { id: "blue", name: "The Blue Room" },
      { id: "hall", name: "Example Hall" }
    ],
    [
      { id: "casey", venueId: "blue", email: null },
      { venueId: "blue", email: "   " },
      { id: "reed", venueId: "hall", email: "booking@" }
    ]
  );
  const response = await service.execute(
    "artist-a",
    { intent: "draft_venue_outreach", dryRun: true },
    "operator@test.invalid",
    "operator-a"
  );
  assert.deepEqual(approvalsCreated, []);
  assert.equal(response.result.approvalId, null);
  assert.deepEqual(response.result.draftPreviews, []);
  const shown = shared.presentCommandResult(response);
  assert.match(shown.answer, /No drafts/i);
  assert.match(shown.answer, /The Blue Room/);
  assert.match(shown.answer, /Example Hall/);
  assert.match(shown.answer, /Contacts/);
  assert.match(shown.answer, /valid contact email/i);
  assert.deepEqual(shown.records.map(record => record.label), [
    "Add a working email for The Blue Room",
    "Add a working email for Example Hall"
  ]);
  assert.deepEqual(shown.records.map((record) => record.href), [
    "/contacts?venue=blue&contact=casey",
    "/contacts?venue=hall&contact=reed"
  ]);
});

test("venue outreach leaves out a venue with no contact at all and creates no approval", async () => {
  const { service, approvalsCreated, draftEvents } = makeOutreachService([{ id: "hall", name: "River Hall" }], []);
  const response = await service.execute("artist-a", { intent: "draft_venue_outreach" }, "operator@test.invalid");
  assert.deepEqual(approvalsCreated, []);
  assert.equal(response.result.approvalId, null);
  assert.deepEqual(response.result.draftPreviews, []);
  assert.match(response.result.note, /River Hall.*Contacts/);
  assert.deepEqual(draftEvents, []);
});

test("venue outreach makes no approval request for a band without venues", async () => {
  const shared = await loadShared("manager-assistant.js");
  const empty = makeOutreachService([], []);
  const withNothing = await empty.service.execute(
    "artist-a",
    { intent: "draft_venue_outreach", dryRun: true },
    "operator@test.invalid",
    "operator-a"
  );
  assert.deepEqual(empty.approvalsCreated, []);
  assert.deepEqual(empty.draftEvents, []);
  assert.equal(withNothing.result.approvalId, null);
  assert.match(withNothing.result.note, /no venues/i);
  assert.deepEqual(shared.presentCommandResult(withNothing).records, []);
});

test("venue outreach skips a saved placeholder and malformed addresses before choosing a contact", async () => {
  const { service, approvalsCreated } = makeOutreachService(
    [{ id: "hall", name: "Example Hall" }],
    [" Booking@Venue.Mock ", "booking@hall..test", " buyer@hall.test "].map(email => ({ venueId: "hall", email }))
  );
  await service.execute("artist-a", { text: "Draft venue emails" }, "operator@test.invalid");
  assert.deepEqual(approvalsCreated[0].payload.drafts.map(d => d.message.to), ["buyer@hall.test"]);
});

test("venue outreach can reach the fourth ranked venue when the first three have no email", async () => {
  const venues = ["Blue Room", "Union Hall", "Red Bar", "River Hall"].map(name => ({ id: name, name }));
  const { service, approvalsCreated } = makeOutreachService(venues, [{ venueId: "River Hall", email: "booking@river.test" }]);
  const { result } = await service.execute("artist-a", { intent: "draft_venue_outreach" }, "operator@test.invalid");
  assert.deepEqual(result.skippedVenues.map(v => v.name), ["Blue Room", "Union Hall", "Red Bar"]);
  assert.deepEqual(approvalsCreated.flatMap(a => a.payload.drafts.map(d => d.venueId)), ["River Hall"]);
});

test("venue outreach reaches the sixth venue and continues across pages without exceeding three drafts", async () => {
  const venues = Array.from({ length: 6 }, (_, i) => ({ id: String(i + 1), name: `Venue ${i + 1}` }));
  const contacts = [{ venueId: "6", email: "six@room.test" }];
  const { service, approvalsCreated } = makeOutreachService(venues, contacts);
  const ask = () => service.execute("artist-a", { intent: "draft_venue_outreach" }, "operator@test.invalid");
  await ask();
  assert.deepEqual(approvalsCreated[0].payload.drafts.map(d => d.venueId), ["6"]);
  for (let i = 7; i <= 54; i++) venues.push({ id: String(i), name: `Venue ${i}` });
  contacts.push(...venues.slice(50).map(v => ({ venueId: v.id, email: `room${v.id}@room.test` })));
  await ask();
  assert.deepEqual(approvalsCreated[1].payload.drafts.map(d => d.venueId), ["51", "52", "53"]);
});

test("venue outreach after adding a missing email only drafts for the newly reachable venue", async () => {
  const contacts = [{ venueId: "hall", email: "booking@river.test" }];
  const { service, approvalsCreated } = makeOutreachService(
    [{ id: "hall", name: "River Hall" }, { id: "blue", name: "The Blue Room" }], contacts
  );
  const ask = () => service.execute("artist-a", { intent: "draft_venue_outreach" }, "operator@test.invalid");
  await ask();
  contacts.push({ venueId: "blue", email: "casey@blue.test" });
  const { result } = await ask();
  assert.deepEqual(approvalsCreated.flatMap(a => a.payload.drafts.map(d => d.venueId)), ["hall", "blue"]);
  assert.match(result.note, /The Blue Room/);
  assert.match(result.note, /River Hall.*already/);
  const repeat = await ask();
  assert.equal(repeat.result.approvalId, null);
  assert.equal(approvalsCreated.length, 2);
  assert.match(repeat.result.note, /already.*Approvals/);

  contacts[0].email = "new@river.test";
  const corrected = await ask();
  assert.deepEqual(approvalsCreated[2].payload.drafts.map(d => d.message.to), ["new@river.test"]);
  assert.match(corrected.result.note, /River Hall uses a different email address/);
  assert.equal(approvalsCreated[0].payload.drafts[0].message.to, "booking@river.test");
  contacts[0].email = " NEW@river.test ";
  const unchanged = await ask();
  assert.equal(unchanged.result.approvalId, null);
  assert.match(unchanged.result.note, /River Hall uses a different email address/);
  assert.equal(approvalsCreated.length, 3);
});

test("an old mixed batch stays blocked and does not prevent a usable River Hall draft", async () => {
  const { service, approvalsCreated } = makeOutreachService(
    [{ id: "hall", name: "River Hall" }], [{ venueId: "hall", email: "booking@river.test" }]
  );
  const old = {
    id: "old", artistId: "artist-a", status: "pending", actionType: "outbound_email_batch",
    payload: { proposedInCommand: true, drafts: [
      { venueId: "hall", message: { to: "booking@river.test", subject: "Show inquiry", body: "Hello" } },
      { venueId: "blue", message: { to: "booking@venue.mock", subject: "Show inquiry", body: "Hello" } }
    ] }
  };
  approvalsCreated.push(old);
  const { result } = await service.execute("artist-a", { intent: "draft_venue_outreach" }, "operator@test.invalid");
  assert.match(result.note, /River Hall is blocked by a placeholder address/);
  assert.doesNotMatch(result.note, /already has a draft/);
  assert.deepEqual(approvalsCreated[1].payload.drafts.map(d => d.message.to), ["booking@river.test"]);
  await assert.rejects(isolatedGuardrails().enforce(null, old), error =>
    error.getResponse().findings.some(f => f.code === "placeholder_recipient" && f.severity === "block"));
});
