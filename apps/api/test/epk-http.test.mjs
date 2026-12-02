import "reflect-metadata";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import authMod from "../dist/auth/auth.service.js";
import signupPolicyMod from "../dist/auth/signup-policy.service.js";
import membershipMod from "../dist/auth/membership.service.js";
import guardMod from "../dist/auth/session-auth.guard.js";
import sessionMod from "../dist/auth/session-cookie.js";
import controllerMod from "../dist/epk/epk.controller.js";
import epkMod from "../dist/epk/epk.service.js";
import prismaMod from "../dist/prisma/prisma.service.js";

test("GET /epk uses session membership, permits a viewer, and projects only press kit data", async (t) => {
  const operatorId = "test-operator";
  const currentArtistId = "test-band";
  const viewerArtistId = "example-band";
  const unrelatedArtistId = "unrelated-test-band";
  const signingKey = randomBytes(32).toString("hex");
  const reads = [];
  const client = {
    operator: { findUnique: async () => ({ id: operatorId, email: "operator@example.com" }) },
    artistMembership: { findUnique: async ({ where: { operatorId_artistId: scope } }) => {
      assert.equal(scope.operatorId, operatorId);
      if (scope.artistId === currentArtistId) return { role: "member" };
      if (scope.artistId === viewerArtistId) return { role: "viewer" };
      return null;
    } },
    artist: { findUnique: async ({ where, select }) => {
      const { id } = where;
      reads.push(id);
      assert.deepEqual(Object.keys(select).sort(), ["bandMembers", "bookingProfile", "name"]);
      assert.deepEqual(Object.keys(select.bookingProfile.select).sort(), [
        "bookingPitch", "genres", "homeCity", "homeCountry", "homeRegion", "liveVideoUrl", "pressKitUrl",
        "targetCapacityMax", "targetCapacityMin"
      ]);
      assert.deepEqual(select.bandMembers.where, { active: true });
      assert.deepEqual(select.bandMembers.select, { name: true, roles: true, active: true });
      const label = id === viewerArtistId ? "Example" : "Test";
      return {
        id, name: `${label} Band`, contacts: [{ email: "contact@example.com" }],
        bookingProfile: {
          artistId: id, homeCity: `${label} City`, genres: ["Rock"],
          targetCapacityMin: 50, targetCapacityMax: 150,
          bookingPitch: `${label} Band plays original music.`, liveVideoUrl: "https://example.com/live"
        },
        bandMembers: [{
          name: `${label} Performer`, roles: ["Guitar"], active: true, id: "test-performer",
          email: "performer@example.com", phone: "Example phone", notes: "Example notes", linkedOperatorId: operatorId,
          instruments: ["Example instrument"]
        }]
      };
    } }
  };
  const module = await Test.createTestingModule({
    controllers: [controllerMod.EpkController],
    providers: [
      epkMod.EpkService, authMod.AuthService, signupPolicyMod.SignupPolicyService, membershipMod.MembershipService, guardMod.SessionAuthGuard,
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
    v: 1, operatorId, currentArtistId, iat: now, exp: now + 60_000
  }, signingKey)}`;
  const get = (headers) => app.inject({ method: "GET", url: "/epk", headers });
  assert.equal((await get({ "x-artist-id": viewerArtistId })).statusCode, 401);
  assert.equal((await get({ cookie, "x-artist-id": unrelatedArtistId })).statusCode, 403);
  assert.deepEqual(reads, []);

  const current = await get({ cookie });
  assert.equal(current.statusCode, 200);
  assert.equal(current.json().bandName, "Test Band");

  const viewer = await get({ cookie, "x-artist-id": viewerArtistId });
  assert.equal(viewer.statusCode, 200);
  assert.equal(viewer.headers["cache-control"], "private, no-store");
  assert.deepEqual(viewer.json(), {
    bandName: "Example Band",
    bookingPitch: "Example Band plays original music.",
    genres: ["Rock"],
    homeMarket: "Example City",
    capacityRange: { min: 50, max: 150 },
    members: [{ name: "Example Performer", roles: ["Guitar"] }],
    links: { pressKitUrl: null, liveVideoUrl: "https://example.com/live" },
    completeness: []
  });
  assert.deepEqual(reads, [currentArtistId, viewerArtistId]);
});
