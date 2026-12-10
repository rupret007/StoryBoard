import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import authMod from "../dist/auth/auth.service.js";
import signupMod from "../dist/auth/signup-policy.service.js";
import membershipMod from "../dist/auth/membership.service.js";
import guardMod from "../dist/auth/session-auth.guard.js";
import sessionMod from "../dist/auth/session-cookie.js";
import controllerMod from "../dist/epk/seo-export.controller.js";
import seoMod from "../dist/epk/seo-export.service.js";
import prismaMod from "../dist/prisma/prisma.service.js";

const { SeoExportService } = seoMod;

test("the show endpoint selects only export facts from the requested band", async () => {
  const service = new SeoExportService({
    client: { bandEvent: { findFirst: async ({ where, select }) => {
      assert.deepEqual(where, {
        id: "show-1", artistId: "band-a", type: "gig", status: { in: ["confirmed", "completed", "cancelled"] }
      });
      assert.deepEqual(select.venue.where, { artistId: "band-a" });
      for (const field of ["productionNotes", "guaranteeMinor", "contact", "tasks"]) assert.equal(select[field], undefined);
      return {
        type: "gig", status: "confirmed", title: "Example Band at the Summer Series",
        startsAt: new Date("2030-01-13T01:00:00Z"), timezone: "America/Chicago",
        venue: { name: "Example Room", addressLine: "100 Example Way", city: "Example City" },
        artist: { name: "Example Band", bookingProfile: { genres: ["Indie pop"] } }
      };
    } } }
  });
  const json = JSON.parse(await service.event("band-a", "show-1", {
    organizerName: "Example Presents",
    ticketUrl: "https://example.test/tickets",
    price: "5.25",
    currency: "USD"
  }));
  assert.equal(json.startDate, "2030-01-12T19:00:00-06:00");
  assert.equal(json.performer.name, "Example Band");
  assert.equal(json.location.address.addressLocality, "Example City");
  assert.equal(json.organizer.name, "Example Presents");
  assert.equal(json.offers.price, 5.25);
});

test("the band endpoint scopes the group to the requesting workspace", async () => {
  const service = new SeoExportService({
    client: { artist: { findUnique: async ({ where }) => {
      assert.deepEqual(where, { id: "band-b" });
      return { name: "Example Duo", bookingProfile: null };
    } } }
  });
  assert.deepEqual(JSON.parse(await service.group("band-b")), {
    "@context": "https://schema.org", "@type": "MusicGroup", name: "Example Duo"
  });
});

test("an unavailable show is a 404 and missing recorded fields return 422", async () => {
  const client = { bandEvent: { findFirst: async () => null } };
  const service = new SeoExportService({ client });
  await assert.rejects(service.event("band-a", "other-show"), { status: 404 });
  client.bandEvent.findFirst = async () => ({ type: "gig", status: "confirmed", title: "Example Show", artist: { name: "Example Band" } });
  await assert.rejects(service.event("band-a", "show-1"), { status: 422 });
});

test("the export route returns private JSON-LD for authenticated members only", async (t) => {
  const operatorId = "example-operator";
  const signingKey = "unit-test-session-key";
  const client = {
    operator: { findUnique: async () => ({ id: operatorId, email: "operator@example.test" }) },
    artistMembership: { findUnique: async ({ where: { operatorId_artistId: scope } }) =>
      scope.artistId === "band-a" && scope.operatorId === operatorId ? { role: "viewer" } : null },
    artist: { findUnique: async () => ({ name: "Example Band", bookingProfile: null }) }
  };
  const module = await Test.createTestingModule({
    controllers: [controllerMod.SeoExportController],
    providers: [
      SeoExportService, authMod.AuthService, signupMod.SignupPolicyService,
      membershipMod.MembershipService, guardMod.SessionAuthGuard,
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: signingKey }) },
      { provide: prismaMod.PrismaService, useValue: { client } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const now = Date.now();
  const cookie = `sb_session=${sessionMod.signSessionPayload({
    v: 1, operatorId, currentArtistId: "band-a", iat: now, exp: now + 60_000
  }, signingKey)}`;
  const get = (headers) => app.inject({ method: "GET", url: "/exports/music-group.jsonld", headers });
  assert.equal((await get({})).statusCode, 401);
  assert.equal((await get({ cookie, "x-artist-id": "other-band" })).statusCode, 403);
  const response = await get({ cookie });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["content-type"], /^application\/ld\+json/);
  assert.equal(response.headers["cache-control"], "private, no-store");
  assert.equal(response.json()["@type"], "MusicGroup");
});
