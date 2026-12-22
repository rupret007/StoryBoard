import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { AuditEventsController } = require("../dist/audit-events/audit-events.controller.js");
const { AuditService } = require("../dist/audit/audit.service.js");
const { OutreachIntelligenceController } = require("../dist/booking/outreach-intelligence.controller.js");
const { OutreachIntelligenceService } = require("../dist/booking/outreach-intelligence.service.js");
const { BookingProfilesService } = require("../dist/booking/booking-profiles.service.js");
const { SessionAuthGuard } = require("../dist/auth/session-auth.guard.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");

const operator = { id: "person", email: "person@example.org" };
const membership = {
  resolveArtistId(id, session, header) {
    assert.equal(id, operator.id);
    assert.equal(session, null);
    return header ?? "band-a";
  }
};
const roles = (role) =>
  new RolePolicyService({ client: { artistMembership: { findUnique: async () => ({ role }) } } });
const input = {
  action: "reply.recorded",
  category: "reply",
  title: "Reply logged",
  summary: "Asked about dates",
  externalRef: "ref1"
};

test("both controllers require a session and both writes reject viewers before accessing data", async () => {
  for (const controller of [AuditEventsController, OutreachIntelligenceController]) {
    assert.ok(Reflect.getMetadata("__guards__", controller).includes(SessionAuthGuard));
  }
  const guard = new SessionAuthGuard({ parseSessionFromRequest: () => null });
  await assert.rejects(guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({}) }) }), {
    status: 401
  });
  const viewer = roles("viewer");
  await assert.rejects(new AuditEventsController({}, membership, viewer, {}).ingest(input, operator, {}), {
    status: 403
  });
  await assert.rejects(
    new OutreachIntelligenceController({}, membership, viewer).draft({ targetId: "a" }, operator, {}),
    { status: 403 }
  );
});

test("POST ingest deduplicates per band, preserves actor and rejects unsafe links", async () => {
  const events = [];
  const locks = [];
  const db = {
    $transaction: (fn) => fn(db),
    $executeRaw: (sql, key) => locks.push(key),
    auditEvent: {
      findFirst({ where }) {
        assert.deepEqual(where.metadata.path, ["externalRef"]);
        return events.find(
          (e) => e.artistId === where.artistId && e.metadata.externalRef === where.metadata.equals
        );
      },
      create({ data }) {
        const event = { ...data, id: String(events.length) };
        events.push(event);
        return event;
      }
    }
  };
  const api = new AuditEventsController(
    { client: db },
    membership,
    roles("member"),
    new AuditService({ client: db })
  );
  const ingest = (data, band) => api.ingest(data, operator, {}, band);
  const first = await ingest(input);
  assert.equal(first.actorOperatorId, operator.id);
  assert.deepEqual(await ingest({ ...input, summary: "Retry" }), first);
  assert.notEqual((await ingest(input, "band-b")).id, first.id);
  assert.equal(locks[0], locks[1]);
  assert.notEqual(locks[0], locks[2]);
  await ingest({ ...input, externalRef: undefined });
  await ingest({ ...input, externalRef: undefined });
  assert.equal(events.length, 4);
  for (const patch of [
    { externalUrl: "javascript:bad()" },
    { category: "unknown" },
    { nextActionDueAt: "yesterday" }
  ]) {
    await assert.rejects(ingest({ ...input, ...patch }), { status: 400 });
  }
});

test("GET workspace scopes sources, joins latest activity, and POST pitch-draft uses only saved eligible targets", async () => {
  const rows = (data) => ({
    findMany({ where }) {
      assert.equal(where.artistId, "band-a");
      return data.filter((row) => !where.id || row.id === where.id);
    }
  });
  const db = {
    bandVoicePreferences: { findUnique: async () => null },
    bandMemoryRule: { findMany: async () => [] },
    artist: {
      findUniqueOrThrow({ where }) {
        assert.equal(where.id, "band-a");
        return {
          name: "Paper Lights",
          bookingProfile: { targetCapacityMax: 150, genres: ["pop"], showSwapMarket: "Lake City" }
        };
      }
    },
    bookingProspect: rows([
      {
        id: "room",
        name: "Room",
        capacity: 120,
        campaignRecipients: [
          {
            id: "r",
            campaign: {},
            status: "replied",
            followUpDueAt: new Date("2001-02-01"),
            replies: [{ summary: "Which dates?", providerThreadId: "thread-example", intent: "needs_info" }],
            deliveries: []
          }
        ]
      },
      { id: "large", capacity: 1000, name: "Arena", campaignRecipients: [] }
    ]),
    bookingCampaignRecipient: { findMany: () => [] },
    networkConnection: rows([
      {
        id: "duo",
        homeCity: "Oklahoma City",
        kind: "band",
        name: "New\u2014Duo",
        genres: ["pop"],
        introducedById: "radio",
        introducedBy: { id: "radio", name: "Example Radio", artistId: "band-a", status: "active", notes: "private introducer details" },
        venues: [{ connectionId: "duo", venue: { artistId: "band-a", name: "Oak Stage" }, relation: "played" }],
        touches: [{ artistId: "band-a", connectionId: "duo", occurredAt: new Date("2026-12-19T01:00:00Z"),
          kind: "reply_logged", outcome: "interested", summary: "Interested" }]
      },
      {
        id: "blocked",
        kind: "promoter",
        name: "Agency",
        contact: { artistId: "band-a", email: "blocked@example.org" },
        touches: []
      }
    ]),
    bookingOptOut: rows([{ kind: "email", value: "blocked@example.org" }]),
    venue: rows([])
  };
  const api = new OutreachIntelligenceController(
    new OutreachIntelligenceService({ client: db }),
    membership,
    roles("member")
  );
  const { plan, counts } = await api.get(operator, {});
  assert.deepEqual(counts, {
    queued: 0,
    replied_warm: 1,
    sent: 0,
    passed: 0,
    booked: 0,
    excluded: 2,
    follow_up_due: 1
  });
  const room = [...plan.wave1, ...plan.wave2].find((row) => row.id === "room");
  const band = [...plan.wave1, ...plan.wave2].find(row => row.id === "duo");
  assert.deepEqual(band.networkHistory, ["Introduced by Example Radio", "Reply logged \u00b7 Dec 18, 2026", "Played at Oak Stage"]);
  assert.doesNotMatch(JSON.stringify(plan), /private introducer/);
  assert.equal(room.providerThreadId, "thread-example");
  assert.equal(room.replySummary, "Which dates?");
  await assert.rejects(api.draft({ targetId: "room" }, operator, {}), /Add the city/);
  const draft = await api.draft({ targetId: "duo" }, operator, {});
  assert.doesNotMatch(JSON.stringify(draft), /Example Radio|Oak Stage|Reply logged|private introducer/);
  assert.match(draft.body, /show swap in Lake City/);
  assert.match(draft.body, /looking to play in Oklahoma City/);
  assert.match(draft.subject, /Oklahoma City/);
  assert.doesNotMatch(draft.subject, /Lake City/);
  assert.doesNotMatch(draft.subject + draft.body, /[\u2013\u2014]/);
  for (const targetId of ["blocked", "large", ""])
    await assert.rejects(api.draft({ targetId }, operator, {}), { status: 400 });
  await assert.rejects(api.draft({ targetId: "missing" }, operator, {}), { status: 404 });
});

test("profile promo and writing preferences survive unrelated partial updates", async () => {
  let saved;
  const service = new BookingProfilesService(
    {
      client: {
        artistBookingProfile: {
          upsert({ create, update }) {
            saved = saved ? { ...saved, ...update } : create;
            return saved;
          },
          findUnique: () => saved
        }
      }
    },
    { log() {} }
  );
  const promo = {
    activePromoTitle: "Live",
    activePromoUrl: "https://example.org/live",
    showSwapMarket: "Bay City",
    setLengthMinutes: 40,
    changeoverMinutes: 10,
    outreachWritingRules: { concise: false, plainEnglish: true, noEmDashes: true }
  };
  await service.put("band-a", promo);
  await service.put("band-a", { genres: ["folk"] });
  const { profile } = await service.get("band-a");
  for (const [key, value] of Object.entries(promo)) assert.deepEqual(profile[key], value);
});

test("source suggestions require a fresh, unambiguous city and name match and never enrich a pitch", async () => {
  const { possibleArtistSource } = require("../dist/booking/public-artist-sources.js");
  const now = new Date("2026-12-21T12:00:00Z");
  assert.ok(possibleArtistSource("  STEPMOM ", "Oklahoma City", now));
  assert.equal(possibleArtistSource("stepmom", "Austin", now), null);
  assert.equal(possibleArtistSource("stepmom", null, now), null);
  assert.equal(possibleArtistSource("stepmom trio", "Oklahoma City", now), null);
  assert.equal(possibleArtistSource("stepmom", "Oklahoma City", new Date("2028-01-01")), null);
  const data = [
    { id: "1", artistId: "a", name: "stepmom", homeCity: "Oklahoma City", kind: "band" },
    { id: "2", artistId: "a", name: "Tar Creek", homeCity: "Oklahoma City", kind: "promoter" },
    { id: "3", artistId: "a", name: "terrible thieves", homeCity: "Oklahoma City", kind: "band", link: "https://bandcamp.com/" },
    { id: "4", artistId: "a", name: "Tar Creek", homeCity: "Oklahoma City", kind: "band", contact: { email: "a@fixture.example.test", artistId: "a" } },
    { id: "6", artistId: "a", name: "Saved sample", kind: "band", link: "https://bandcamp.com/test",
      contact: { email: "a@fixture.example.test", artistId: "a" } },
    { id: "5", artistId: "b", name: "Foreign", homeCity: "Oklahoma City", kind: "band", link: "https://musicbrainz.org/" }
  ];
  const empty = { findMany: () => [] };
  const api = new OutreachIntelligenceService({ client: {
    artist: { findUniqueOrThrow: () => ({ name: "Example Act", slug: "fixture" }) },
    bookingProspect: { findMany: () => [{ id: "hall", name: "Hall", city: "Example City", websiteUrl: "https://bandcamp.com/music",
      venue: { artistId: "b", capacity: 101, genres: ["Foreign"] }, campaignRecipients: [] }] },
    networkConnection: { findMany: ({ where }) => data.filter(row => row.artistId === where.artistId)
      .map(row => ({ ...row, genres: ["rock"], touches: [] })) },
    bookingOptOut: empty, venue: empty, bookingCampaignRecipient: empty
  } });
  const { plan } = await api.workspace("a", now);
  const rows = [...plan.wave1, ...plan.wave2];
  const byId = id => rows.find(row => row.id === id);
  assert.equal(byId("1").possibleSource.url, "https://stepmomband.com/about");
  assert.deepEqual(byId("1").genres, ["rock"]);
  const { generateTailoredPitch } = require("@storyboard/shared");
  const pitch = generateTailoredPitch(byId("1"), { bandName: "Example Act" });
  assert.doesNotMatch(pitch.subject + pitch.body, /stepmomband|art punk/i);
  assert.equal(byId("2").possibleSource, null);
  assert.equal(byId("3").possibleSource, null);
  assert.equal(byId("3").savedLink, "https://bandcamp.com/");
  assert.equal(byId("4").sample, true);
  assert.equal(byId("6").savedLink, null);
  assert.equal(byId("4").possibleSource, null);
  assert.equal(byId("hall").savedLink, "https://bandcamp.com/music");
  assert.equal(byId("hall").capacity, null);
  assert.doesNotMatch(JSON.stringify(rows), /Foreign|musicbrainz/);
});

test("profile history checks same-band relations in a single workspace query for small and large waves", async () => {
  for (const size of [1, 100]) {
    let calls = 0;
    const empty = { findMany: () => [] };
    const api = new OutreachIntelligenceService({ client: {
      artist: { findUniqueOrThrow: () => ({ name: "Example Act", slug: "fixture" }) },
      networkConnection: { findMany: ({ where, include }) => {
        calls++;
        assert.equal(where.artistId, "a");
        assert.equal(include.venues.where.venue.artistId, "a");
        assert.equal(include.venues.take, 2);
        assert.equal(include.touches.where.artistId, "a");
        assert.equal(include.touches.take, 1);
        return Array.from({ length: size }, (_, i) => ({
          id: String(i), artistId: "a", name: "Fixture " + i, kind: "band", genres: [],
          introducedById: "intro", introducedBy: { id: "intro", name: "Hidden person",
            artistId: i % 2 ? "a" : "b", status: i % 2 ? "archived" : "active" },
          venues: [{ connectionId: String(i), venue: { artistId: "b", name: "Hidden venue" }, relation: "played" },
            { connectionId: "wrong", venue: { artistId: "a", name: "Hidden room" }, relation: "books" }],
          touches: [{ artistId: "b", connectionId: String(i), summary: "Hidden conversation", kind: "played_together", occurredAt: new Date() }]
        }));
      } },
      bookingProspect: empty, bookingOptOut: empty, venue: empty, bookingCampaignRecipient: empty
    } });
    const { plan } = await api.workspace("a");
    assert.equal(calls, 1);
    assert.equal(plan.wave1.length + plan.wave2.length, size);
    assert.doesNotMatch(JSON.stringify(plan), /Hidden|networkHistory/);
  }
});

test("discovery's shared room listings never become verified performances in profiles", async () => {
  const empty = { findMany: () => [] };
  const api = new OutreachIntelligenceService({ client: {
    artist: { findUniqueOrThrow: () => ({ name: "Example Act", slug: "fixture" }) },
    networkConnection: { findMany: () => ["active", "suggested"].map((status, i) => ({
      id: String(i), artistId: "a", name: "Fixture " + i, kind: "band", genres: [], status,
      sourceMetadata: i === 0 ? { source: "discovery", venues: [{ name: "Old Room", dates: ["2026-01-01"] }] } : null,
      venues: [{ connectionId: String(i), venue: { artistId: "a", name: "West Hall" }, relation: "played" }], touches: []
    })) },
    bookingProspect: { findMany: () => [{ id: "event", name: "Fixture Fest", kind: "festival", campaignRecipients: [] }] },
    bookingOptOut: empty, venue: empty, bookingCampaignRecipient: empty
  } });
  const { plan } = await api.workspace("a");
  const rows = [...plan.wave1, ...plan.wave2];
  assert.equal(rows.find(r => r.id === "event").eventKind, "festival");
  for (const id of ["0", "1"]) {
    assert.deepEqual(rows.find(r => r.id === id).networkHistory, ["Possible connection to West Hall"]);
  }
  assert.doesNotMatch(JSON.stringify(plan), /Old Room|2026-01-01|Played at/);
});
