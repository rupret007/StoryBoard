import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { CalendarFeedController, CalendarFeedPublicController } = require("../dist/calendar-feed/calendar-feed.controller.js");
const { CalendarFeedService } = require("../dist/calendar-feed/calendar-feed.service.js");
const { calendarFeedHttpOptions } = require("../dist/calendar-feed/calendar-feed-http.js");
const { renderCalendar } = require("../dist/calendar-feed/ics.js");
const { CalendarFeedRateLimiter, CALENDAR_FEED_RATE_LIMIT } = require("../dist/calendar-feed/feed-rate-limit.js");
const { FixedWindowRateLimiter } = require("../dist/common/fixed-window-rate-limiter.js");
const { AuthService } = require("../dist/auth/auth.service.js");
const { MembershipService } = require("../dist/auth/membership.service.js");

const actor = { id: "test-operator", email: "member@example.com" };
const now = new Date("2040-02-01T02:30:00Z");
const day = 86_400_000;
const example = {
  id: "test-event", artistId: "band-a", title: "Test Show", type: "gig", status: "cancelled", startsAt: now,
  endsAt: null, updatedAt: now, locationName: "Example Hall", venue: null,
  productionNotes: "Private notes", guaranteeMinor: 999999, contact: { email: "contact@example.com" }
};

test("ICS escapes text, folds at 75 UTF-8 octets and emits only the allowed fields", () => {
  const title = "Example\\Show, Part; 2\r\n" + "🎵é".repeat(32);
  const rendered = renderCalendar("Test, Band", [
    { ...example, title }, { ...example, startsAt: new Date("2040-02-02T19:00:00-06:00"), endsAt: new Date("2040-02-02T22:00:00-06:00") }
  ]);
  assert.ok(rendered.endsWith("\r\n"));
  assert.ok(!/[\r\n]/.test(rendered.replaceAll("\r\n", "")));
  const lines = rendered.split("\r\n");
  assert.ok(lines.some((line) => line.startsWith(" ")));
  assert.ok(lines.every((line) => Buffer.byteLength(line) <= 75));
  const unfolded = rendered.replaceAll("\r\n ", "");
  assert.match(unfolded, /X-WR-CALNAME:Test\\, Band \(StoryBoard\)/);
  assert.ok(unfolded.includes("SUMMARY:Example\\\\Show\\, Part\\; 2\\n" + "🎵é".repeat(32) + " (Gig)"));
  assert.match(unfolded, /DTSTAMP:20400201T023000Z\r\nDTSTART:20400201T023000Z\r\nDTEND:20400201T043000Z/);
  assert.match(unfolded, /DTSTART:20400203T010000Z\r\nDTEND:20400203T040000Z/);
  const eventLines = unfolded.split("BEGIN:VEVENT\r\n")[1].split("END:VEVENT")[0].trim().split("\r\n");
  assert.deepEqual(eventLines.map((line) => line.split(":")[0]), ["UID", "DTSTAMP", "DTSTART", "DTEND", "SUMMARY", "LOCATION", "STATUS"]);
  assert.match(unfolded, /STATUS:CANCELLED/);
  assert.doesNotMatch(unfolded, /Private notes|999999|contact@example.com/);
});

const clock = (instant, timeZone) => new Intl.DateTimeFormat("en-US", {
  timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
}).format(instant);
const escaped = (value) => value.replace(/[,;]/g, "\\$&");

test("holds and confirmed shows keep venue time, address, and schedule without private fields", () => {
  const zone = "America/Chicago";
  const loadInAt = new Date("2040-06-15T20:00:00Z");
  const doorsAt = new Date("2040-06-16T00:00:00Z");
  const setAt = new Date("2040-06-16T01:00:00Z");
  const curfewAt = new Date("2040-06-16T04:00:00Z");
  const dateOnly = new Date("2040-06-16T00:00:00Z");
  const rendered = renderCalendar("Rad Dad", [
    {
      ...example, id: "confirmed-show", title: "Example Confirmed Show", status: "confirmed",
      startsAt: setAt, endsAt: curfewAt, timezone: zone, address: "100 Main Street",
      loadInAt, doorsAt, setAt, curfewAt,
      venue: { name: "Example Hall", city: "Chicago", addressLine: "999 Billing Dock", region: "IL", notes: "venue secret notes" },
      guaranteeMinor: 250000, depositMinor: 50000, currency: "USD",
      productionNotes: "Offer Coach: never print this", hospitalityNotes: "private rider caviar",
      travelNotes: "van lock code 4242", cancellationTerms: "fifty percent kill fee",
      contact: { email: "promoter@secret.test", phone: "+1-555-0199" },
      paymentTerms: "wire the guarantee"
    },
    {
      ...example, id: "hold-show", title: "Example Hold", status: "hold", allDay: true,
      startsAt: dateOnly, endsAt: null, timezone: "America/Los_Angeles",
      opportunity: { targetDate: dateOnly, proposedFeeMinor: 800000, marketNotes: "Offer Coach: lowball" }
    },
    {
      ...example, id: "bad-zone", title: "Example Bad Zone", status: "confirmed",
      startsAt: new Date("2040-03-01T18:00:00Z"), endsAt: new Date("2040-03-01T20:00:00Z"),
      timezone: "Not/AZone", loadInAt: new Date("2040-03-01T16:00:00Z"),
      buyerEmail: "buyer@secret.test"
    }
  ]);
  const unfolded = rendered.replaceAll("\r\n ", "");
  assert.ok(rendered.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
  const confirmed = unfolded.split("BEGIN:VEVENT\r\n").find((block) => block.includes("UID:confirmed-show@storyboard"));
  assert.match(confirmed, /DTSTART:20400616T010000Z\r\nDTEND:20400616T040000Z/);
  assert.match(confirmed, /STATUS:CONFIRMED/);
  assert.doesNotMatch(confirmed, /TRANSP:TRANSPARENT/);
  assert.match(confirmed, /LOCATION:Example Hall\\, 100 Main Street\\, Chicago\\, IL/);
  assert.match(confirmed, new RegExp(`Times are in America/Chicago\\.\\\\nLoad-in: ${escaped(clock(loadInAt, zone)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  for (const [instant, label] of [[doorsAt, "Doors"], [setAt, "Set time"], [curfewAt, "Curfew"]]) {
    assert.ok(confirmed.includes(`${label}: ${escaped(clock(instant, zone))}`));
  }
  const hold = unfolded.split("BEGIN:VEVENT\r\n").find((block) => block.includes("UID:hold-show@storyboard"));
  assert.match(hold, /DTSTART;VALUE=DATE:20400616\r\nDTEND;VALUE=DATE:20400617/);
  assert.match(hold, /STATUS:TENTATIVE\r\nTRANSP:TRANSPARENT/);
  assert.doesNotMatch(hold, /DTSTART:2040061|T170000|20400615/);
  const badZone = unfolded.split("BEGIN:VEVENT\r\n").find((block) => block.includes("UID:bad-zone@storyboard"));
  assert.match(badZone, /DTSTART:20400301T180000Z\r\nDTEND:20400301T200000Z/);
  assert.match(badZone, /Times are in UTC\./);
  assert.doesNotMatch(badZone, /Not\/AZone/);
  assert.doesNotMatch(unfolded, /250000|50000|800000|promoter@secret\.test|buyer@secret\.test|\+1-555-0199|Offer Coach|caviar|4242|kill fee|wire the guarantee|lowball|venue secret|999 Billing|ATTENDEE|ORGANIZER|mailto/i);
});

test("ICS summary does not repeat the event type when the title is just the type", () => {
  const unfolded = renderCalendar("Test Band", [
    { ...example, type: "rehearsal", title: "Rehearsal" }, { ...example, type: "rehearsal", title: " rehearsal " },
    { ...example, type: "rehearsal", title: "Example Rehearsal" }
  ]).replaceAll("\r\n ", "");
  const summaries = unfolded.split("\r\n").filter((line) => line.startsWith("SUMMARY:"));
  assert.deepEqual(summaries, ["SUMMARY:Rehearsal", "SUMMARY:Rehearsal", "SUMMARY:Example Rehearsal (Rehearsal)"]);
});

test("street addresses are included for gigs only", () => {
  const unfolded = renderCalendar("Rad Dad", [
    {
      ...example, id: "gig-address", type: "gig", title: "Gig With Address", address: "100 Main Street",
      venue: { name: "Hall", city: "Austin", addressLine: "999 Dock", region: "TX" }
    },
    {
      ...example, id: "rehearsal-address", type: "rehearsal", title: "Private Rehearsal", address: "12 Home Lane",
      locationName: "Garage", venue: { name: "Home", city: "Austin", addressLine: "12 Home Lane", region: "TX" }
    },
    {
      ...example, id: "studio-address", type: "studio", title: "Studio Day", address: "400 Secret Ave",
      venue: null, locationName: "Studio A"
    }
  ]).replaceAll("\r\n ", "");
  const block = (id) => unfolded.split("BEGIN:VEVENT\r\n").find((entry) => entry.includes(`UID:${id}@storyboard`));
  assert.match(block("gig-address"), /LOCATION:Hall\\, 100 Main Street\\, Austin\\, TX/);
  assert.match(block("rehearsal-address"), /LOCATION:Home\\, Austin\\, TX/);
  assert.doesNotMatch(block("rehearsal-address"), /12 Home Lane|999 Dock|Garage/);
  assert.doesNotMatch(block("studio-address"), /LOCATION:|Studio A|400 Secret Ave/);
  assert.doesNotMatch(unfolded, /12 Home Lane|400 Secret Ave|999 Dock/);
});

test("typed places stay out of the feed for every event that is not a gig, while gigs keep them", () => {
  const typed = "Sam's place, 12 Elm Street, Apt 4";
  const others = ["rehearsal", "studio", "release", "promotion", "travel", "meeting"];
  const events = others.flatMap((type) => ["confirmed", "hold"].map((status) => ({
    ...example, id: `${type}-${status}`, type, status, title: `Private ${type}`,
    venue: null, locationName: typed, address: "77 Hidden Road"
  })));
  events.push(
    { ...example, id: "typed-gig", type: "gig", status: "confirmed", title: "Example Hall Show", venue: null,
      locationName: "Example Hall", address: "1 Stage Street" },
    { ...example, id: "typed-gig-hold", type: "gig", status: "hold", title: "Held Show", venue: null,
      locationName: "Example Room", address: null }
  );
  const unfolded = renderCalendar("Rad Dad", events).replaceAll("\r\n ", "");
  const block = (id) => unfolded.split("BEGIN:VEVENT\r\n").find((entry) => entry.includes(`UID:${id}@storyboard`));
  for (const type of others) {
    for (const status of ["confirmed", "hold"]) {
      const entry = block(`${type}-${status}`);
      assert.ok(entry, `${type} ${status} is still listed`);
      assert.doesNotMatch(entry, /LOCATION:/, `${type} ${status} has no typed place`);
    }
  }
  assert.doesNotMatch(unfolded, /Sam's place|12 Elm Street|Apt 4|77 Hidden Road/);
  assert.match(block("typed-gig"), /LOCATION:Example Hall\\, 1 Stage Street/);
  assert.match(block("typed-gig-hold"), /LOCATION:Example Room/);
});

test("feed token lifecycle, date window, tenant isolation, uniform 404s and HTTP log redaction", async () => {
  const tokens = [], audits = [], logs = [];
  const dateOnlyShow = new Date("2040-02-07T12:00:00Z");
  const scheduled = {
    ...example, id: "scheduled-show", title: "Example Scheduled Show", status: "confirmed",
    startsAt: new Date("2040-06-16T01:00:00Z"), endsAt: new Date("2040-06-16T04:00:00Z"),
    timezone: "America/Chicago", address: null,
    loadInAt: new Date("2040-06-15T20:00:00Z"), doorsAt: new Date("2040-06-16T00:00:00Z"),
    setAt: new Date("2040-06-16T01:00:00Z"), curfewAt: new Date("2040-06-16T04:00:00Z"),
    venue: { name: "Schedule Hall", city: "Chicago", addressLine: "100 Main Street", region: "IL" },
    guaranteeMinor: 250000, productionNotes: "Offer Coach: never print this",
    contact: { email: "promoter@secret.test", phone: "+1-555-0199" }
  };
  const zonedDate = {
    ...example, id: "zoned-date", title: "Example Zoned Date", status: "hold",
    startsAt: new Date("2040-06-16T00:00:00Z"), endsAt: null, timezone: "America/Los_Angeles",
    opportunity: { targetDate: new Date("2040-06-16T00:00:00Z"), proposedFeeMinor: 800000 },
    productionNotes: "private rider caviar"
  };
  const events = [
    example,
    scheduled,
    zonedDate,
    { ...example, id: "confirmed-date", title: "Example Date Only", status: "confirmed", startsAt: dateOnlyShow,
      opportunity: { targetDate: dateOnlyShow } },
    ...[[-30, "Test Lower Boundary"], [365, "Test Upper Boundary"], [-31, "Test Too Old"], [366, "Test Too New"]]
      .map(([offset, title]) => ({ ...example, startsAt: new Date(+now + offset * day), title })),
    { ...example, artistId: "band-b", title: "Test Other Band Show" }
  ];
  let removed = false, lookups = 0, touches = 0;
  const bookingDate = { id: "test-hold", artistId: "band-a", title: "Example Tentative Show", stage: "hold",
    targetDate: new Date("2040-02-23T12:00:00Z"), holdExpiresOn: new Date("2040-02-01"), updatedAt: now, venue: null };
  const bookingDates = [
    bookingDate,
    { ...bookingDate, id: "test-confirmed", stage: "confirmed", title: "Example Confirmed Booking" },
    { ...bookingDate, id: "test-expired", title: "Example Expired Hold", holdExpiresOn: new Date("2040-01-30") },
    { ...bookingDate, id: "test-foreign", title: "Foreign Tentative Show", artistId: "band-b" },
    { ...bookingDate, id: "test-midnight", stage: "hold", title: "Example Midnight Hold",
      targetDate: new Date("2040-06-16T00:00:00Z"), holdExpiresOn: new Date("2040-06-20") },
    { ...bookingDate, id: "test-address", stage: "confirmed", title: "Example Address Show",
      venue: { name: "Confirmed Room", city: "Nashville", addressLine: "50 Broadway", region: "TN", notes: "do not print venue notes", phone: "+1-555-0100" },
      proposedFeeMinor: 800000, paymentTerms: "wire the guarantee", marketNotes: "Offer Coach: lowball" }
  ];
  const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
  const client = {
    $transaction: (run) => run(client),
    artistMembership: { findUnique: async ({ where: { operatorId_artistId: scope } }) =>
      ((!removed && scope.operatorId === actor.id && scope.artistId === "band-a") ||
        (scope.operatorId === "other-operator" && scope.artistId === "band-b")) ? { id: "test-membership", role: "viewer" } : null },
    calendarFeedToken: {
      findFirst: async ({ where }) => tokens.find((row) => matches(row, where)),
      findUnique: async ({ where }) => { lookups++; return tokens.find((row) => matches(row, where)); },
      create: async ({ data }) => {
        const row = { id: String(tokens.length), ...data, createdAt: now, revokedAt: null, lastUsedAt: null, artist: { name: "Test Band" } };
        tokens.push(row);
        return row;
      },
      updateManyAndReturn: async ({ where, data }) =>
        tokens.filter((row) => matches(row, where)).map((row) => Object.assign(row, data)),
      updateMany: async ({ where: { OR, ...where }, data }) => {
        const row = tokens.find((item) => matches(item, where));
        if (row && (!OR || !row.lastUsedAt || row.lastUsedAt <= OR[1].lastUsedAt.lte)) {
          if (data.lastUsedAt) touches++;
          Object.assign(row, data);
        }
      }
    },
    bandEvent: { findMany: async ({ where, select }) => {
      assert.deepEqual(Object.keys(select).sort(), ["address", "curfewAt", "doorsAt", "endsAt", "id", "loadInAt", "locationName", "opportunity", "setAt", "startsAt", "status", "timezone", "title", "type", "updatedAt", "venue"]);
      assert.deepEqual(select.venue.where, { artistId: "band-a" });
      assert.deepEqual(select.venue.select, { name: true, city: true, addressLine: true, region: true });
      assert.deepEqual(select.opportunity.select, { targetDate: true });
      assert.deepEqual(select.opportunity.where, { artistId: "band-a" });
      for (const key of ["guaranteeMinor", "depositMinor", "productionNotes", "hospitalityNotes", "travelNotes", "cancellationTerms", "contact", "contactId", "grossRevenueMinor", "postShowNotes", "soundcheckAt"]) {
        assert.equal(select[key], undefined);
      }
      return events.filter((row) => row.artistId === where.artistId && row.startsAt >= where.startsAt.gte && row.startsAt <= where.startsAt.lte);
    } },
    managerSettings: { findUnique: async () => ({ timezone: "America/Chicago" }) },
    bookingOpportunity: { findMany: async ({ where, select }) => {
      const hold = where.AND[0].OR[1];
      assert.equal(where.AND[1].event.isNot.artistId, where.artistId);
      assert.deepEqual(select.venue.select, { name: true, city: true, addressLine: true, region: true });
      for (const key of ["proposedFeeMinor", "paymentTerms", "negotiationConditions", "marketNotes", "depositDueAt"]) {
        assert.equal(select[key], undefined);
      }
      return bookingDates.filter((row) => row.artistId === where.artistId && row.targetDate >= where.targetDate.gte && row.targetDate < where.targetDate.lt &&
        (row.stage === "confirmed" || (row.stage === hold.stage && row.holdExpiresOn >= hold.OR[1].holdExpiresOn.gte)));
    } }
  };
  const prisma = { client };
  const feed = new CalendarFeedService(prisma, { log: async (entry) => audits.push(entry) }, new ConfigService({ API_URL: "https://example.com/" }));
  const first = await feed.rotate(actor, "band-a");
  const token = (result) => new URL(result.url).pathname.split("/").at(-1).slice(0, -4);
  const old = token(first);
  assert.match(first.url, /^https:\/\/example\.com\/calendar-feed\/[A-Za-z0-9_-]{43}\.ics$/);
  assert.equal(tokens[0].tokenHash, createHash("sha256").update(old).digest("hex"));
  assert.ok(!JSON.stringify(tokens).includes(old));
  assert.deepEqual(await feed.status(actor.id, "band-a"), { active: true, createdAt: now, lastUsedAt: null });
  const calendar = await feed.read(old, now);
  assert.match(calendar, /Test Lower Boundary/);
  assert.match(calendar, /Test Upper Boundary/);
  assert.doesNotMatch(calendar, /Test Other Band|Test Too /);
  assert.match(calendar, /SUMMARY:Example Tentative Show \(Gig\)\r\nSTATUS:TENTATIVE\r\nTRANSP:TRANSPARENT/);
  assert.match(calendar, /SUMMARY:Example Confirmed Booking \(Gig\)\r\nSTATUS:CONFIRMED/);
  assert.match(calendar, /DTSTART;VALUE=DATE:20400207\r\nDTEND;VALUE=DATE:20400208\r\nSUMMARY:Example Date Only/);
  assert.doesNotMatch(calendar, /Example Expired Hold|Foreign Tentative Show/);
  const unfolded = calendar.replaceAll("\r\n ", "");
  const scheduledBlock = unfolded.split("BEGIN:VEVENT\r\n").find((block) => block.includes("UID:scheduled-show@storyboard"));
  assert.match(scheduledBlock, /DTSTART:20400616T010000Z\r\nDTEND:20400616T040000Z/);
  assert.match(scheduledBlock, /STATUS:CONFIRMED/);
  assert.match(scheduledBlock, /LOCATION:Schedule Hall\\, 100 Main Street\\, Chicago\\, IL/);
  assert.ok(scheduledBlock.includes(`Load-in: ${escaped(clock(scheduled.loadInAt, "America/Chicago"))}`));
  assert.ok(scheduledBlock.includes(`Curfew: ${escaped(clock(scheduled.curfewAt, "America/Chicago"))}`));
  const zonedBlock = unfolded.split("BEGIN:VEVENT\r\n").find((block) => block.includes("UID:zoned-date@storyboard"));
  assert.match(zonedBlock, /DTSTART;VALUE=DATE:20400616\r\nDTEND;VALUE=DATE:20400617/);
  assert.match(zonedBlock, /STATUS:TENTATIVE\r\nTRANSP:TRANSPARENT/);
  assert.doesNotMatch(zonedBlock, /20400615|T000000Z|T170000/);
  assert.match(unfolded, /DTSTART;VALUE=DATE:20400616\r\nDTEND;VALUE=DATE:20400617\r\nSUMMARY:Example Midnight Hold/);
  assert.match(unfolded, /SUMMARY:Example Address Show \(Gig\)/);
  assert.match(unfolded, /LOCATION:Confirmed Room\\, 50 Broadway\\, Nashville\\, TN/);
  assert.doesNotMatch(unfolded, /Private notes|999999|contact@example.com|promoter@secret\.test|\+1-555-0199|\+1-555-0100|Offer Coach|caviar|wire the guarantee|lowball|do not print venue notes|800000|250000/);
  await feed.read(old, new Date(+now + 3_599_999));
  assert.equal(touches, 1);
  await feed.read(old, new Date(+now + 3_600_000));
  assert.equal(touches, 2);
  const current = token(await feed.rotate(actor, "band-a"));
  assert.ok(tokens[0].revokedAt);
  assert.notEqual(old, current);
  assert.deepEqual(audits.map(({ action }) => action), ["calendar_feed.created", "calendar_feed.revoked", "calendar_feed.created"]);
  assert.ok(audits.every(({ metadata }) => Object.keys(metadata).length === 0));
  assert.ok([old, current, ...tokens.map((row) => row.tokenHash)].every((value) => !JSON.stringify(audits).includes(value)));

  const module = await Test.createTestingModule({
    controllers: [CalendarFeedController, CalendarFeedPublicController],
    providers: [
      { provide: CalendarFeedService, useValue: feed },
      CalendarFeedRateLimiter,
      { provide: MembershipService, useValue: new MembershipService(prisma) },
      { provide: AuthService, useValue: {
        parseSessionFromRequest: (req) => req.headers.cookie === "viewer=a" ? { operatorId: actor.id, currentArtistId: "band-a" }
          : req.headers.cookie === "viewer=b" ? { operatorId: "other-operator", currentArtistId: "band-b" } : null,
        loadOperatorOrThrow: async (id) => ({ ...actor, id }),
        isDevBypassSession: () => false
      } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter({
    ...calendarFeedHttpOptions,
    logger: { ...calendarFeedHttpOptions.logger, level: "info", stream: new Writable({
      write(chunk, _encoding, done) { logs.push(chunk.toString()); done(); }
    }) }
  }), { logger: false });
  try {
    await app.init();
    const fetchFeed = (credential) => app.inject({ method: "GET", url: `/calendar-feed/${credential}.ics` });
    const good = await fetchFeed(current);
    assert.equal(good.statusCode, 200);
    assert.equal(good.headers["content-type"], "text/calendar; charset=utf-8");
    assert.equal(good.headers["content-disposition"], 'inline; filename="storyboard.ics"');
    assert.equal(good.headers["x-robots-tag"], "noindex");
    assert.equal(good.headers["referrer-policy"], "no-referrer");
    assert.equal(good.headers["cache-control"], "no-store, private");
    const status = (cookie) => app.inject({ method: "GET", url: "/calendar-feed", headers: { cookie } });
    assert.deepEqual(Object.keys((await status("viewer=a")).json()).sort(), ["active", "createdAt", "lastUsedAt"]);
    assert.deepEqual((await status("viewer=b")).json(), { active: false, createdAt: null, lastUsedAt: null });
    assert.equal((await status("")).statusCode, 401);
    for (const method of ["GET", "DELETE"]) {
      const response = await app.inject({ method, url: "/calendar-feed", headers: { cookie: "viewer=b", "x-artist-id": "band-a" } });
      assert.equal(response.statusCode, 403);
    }
    const before = lookups;
    const malformed = await fetchFeed("invalid");
    assert.equal(lookups, before);
    removed = true;
    for (const result of [malformed, await fetchFeed("A".repeat(43)), await fetchFeed(old),
      await fetchFeed(current), await fetchFeed("%ZZ"), await fetchFeed("A".repeat(150))]) {
      assert.equal(result.statusCode, 404);
      assert.equal(result.body, malformed.body);
    }
    assert.ok(tokens[1].revokedAt);
    assert.match(logs.join(""), /\/calendar-feed\/\[redacted\]/);
    assert.ok([old, current, "invalid.ics", "%ZZ"].every((secret) => !logs.join("").includes(secret)));
  } finally {
    await app.close();
  }
});

test("feed rate limiter counts per key, resets per window and fails closed", () => {
  let clock = 0;
  const limiter = new FixedWindowRateLimiter({ limit: 2, windowMs: 1000, maxKeys: 2, now: () => clock });
  assert.equal(limiter.allow("192.0.2.1"), true);
  assert.equal(limiter.allow("192.0.2.1"), true);
  assert.equal(limiter.allow("192.0.2.1"), false);
  assert.equal(limiter.retryAfterSeconds("192.0.2.1"), 1);
  assert.equal(limiter.allow("192.0.2.2"), true);
  // Table full with live windows: a new address is denied rather than evicting someone's window.
  assert.equal(limiter.allow("192.0.2.3"), false);
  assert.equal(limiter.allow(undefined), false);
  assert.equal(limiter.allow(""), false);
  clock = 1000;
  assert.equal(limiter.allow("192.0.2.3"), true);
  assert.equal(limiter.allow("192.0.2.1"), true);
  const broken = new FixedWindowRateLimiter({ limit: 2, windowMs: 1000, maxKeys: 2, now: () => { throw new Error("clock"); } });
  assert.equal(broken.allow("192.0.2.1"), false);
  assert.deepEqual(CALENDAR_FEED_RATE_LIMIT, { limit: 120, windowMs: 600_000, maxKeys: 10_000 });
});

test("public feed is rate limited per socket address before any token work, with an identical response", async () => {
  let reads = 0;
  const feed = { read: async (token) => { reads += 1; if (token !== "A".repeat(42) + "A") throw new (require("@nestjs/common").NotFoundException)(); return "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"; } };
  const module = await Test.createTestingModule({
    controllers: [CalendarFeedPublicController],
    providers: [
      { provide: CalendarFeedService, useValue: feed },
      { provide: CalendarFeedRateLimiter, useValue: new FixedWindowRateLimiter({ limit: 2, windowMs: 600_000, maxKeys: 100 }) }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(calendarFeedHttpOptions), { logger: false });
  try {
    await app.init();
    const get = (token, remoteAddress = "192.0.2.10", headers = {}) =>
      app.inject({ method: "GET", url: `/calendar-feed/${token}.ics`, remoteAddress, headers });
    const valid = "A".repeat(43), invalid = "B".repeat(43);
    assert.equal((await get(valid)).statusCode, 200);
    assert.equal((await get(invalid)).statusCode, 404);
    const readsBefore = reads;
    const limitedValid = await get(valid);
    const limitedInvalid = await get(invalid);
    // Spoofed forwarding headers do not move the request into a fresh bucket.
    const spoofed = await get(valid, "192.0.2.10", { "x-forwarded-for": "198.51.100.7" });
    assert.equal(reads, readsBefore);
    for (const response of [limitedValid, limitedInvalid, spoofed]) {
      assert.equal(response.statusCode, 429);
      assert.equal(response.body, limitedValid.body);
      assert.equal(response.headers["cache-control"], "no-store, private");
      assert.equal(response.headers["x-robots-tag"], "noindex");
      assert.equal(response.headers["referrer-policy"], "no-referrer");
      assert.ok(Number(response.headers["retry-after"]) >= 1);
      assert.ok(!response.body.includes(valid) && !response.body.includes(invalid));
    }
    // The uniform 404 for bad links is unchanged for an address that is under its limit.
    const other = await get(invalid, "192.0.2.11");
    assert.equal(other.statusCode, 404);
    assert.equal(other.body, (await get(invalid, "192.0.2.12")).body);
    assert.equal((await get(valid, "192.0.2.11")).statusCode, 200);
  } finally {
    await app.close();
  }
});

test("undated-times bookings use all-day holds and confirmed dates without invented times", () => {
  const rows = ["hold", "confirmed"].map((status) => ({
    ...example, id: status, status, allDay: true, startsAt: new Date("2040-02-03T12:00:00Z")
  }));
  const calendar = renderCalendar("Test Band", rows);
  assert.match(calendar, /DTSTART;VALUE=DATE:20400203\r\nDTEND;VALUE=DATE:20400204/);
  assert.match(calendar, /STATUS:TENTATIVE\r\nTRANSP:TRANSPARENT/);
  assert.match(calendar, /STATUS:CONFIRMED/);
});
