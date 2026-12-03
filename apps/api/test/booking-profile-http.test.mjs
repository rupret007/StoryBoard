import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import auditMod from "../dist/audit/audit.service.js";
import authMod from "../dist/auth/auth.service.js";
import signupPolicyMod from "../dist/auth/signup-policy.service.js";
import membershipMod from "../dist/auth/membership.service.js";
import rolesMod from "../dist/auth/role-policy.service.js";
import guardMod from "../dist/auth/session-auth.guard.js";
import sessionMod from "../dist/auth/session-cookie.js";
import controllerMod from "../dist/booking/booking-profiles.controller.js";
import profilesMod from "../dist/booking/booking-profiles.service.js";
import prismaMod from "../dist/prisma/prisma.service.js";

test("booking-profile GET and PUT enforce the requested artist and that artist's role", async (t) => {
  const first = "test-band";
  const second = "example-band";
  const member = "test-member";
  const otherMember = "example-member";
  const signingKey = randomBytes(32).toString("hex");
  const profiles = new Map([
    [first, { id: "test-profile", artistId: first, homeCity: "Test City" }],
    [second, { id: "example-profile", artistId: second, homeCity: "Example City" }]
  ]);
  const membershipRoles = new Map([
    [member, new Map([[first, "member"], [second, "viewer"]])],
    [otherMember, new Map([[second, "member"]])]
  ]);
  const audits = [];
  const client = {
    operator: { findUnique: async ({ where }) => membershipRoles.has(where.id)
      ? { id: where.id, email: `${where.id}@example.com`, name: "Test Operator" }
      : null },
    artistMembership: { findUnique: async ({ where: { operatorId_artistId: { operatorId, artistId } } }) => {
      const role = membershipRoles.get(operatorId)?.get(artistId);
      return role ? { role } : null;
    } },
    artistBookingProfile: {
      findUnique: async ({ where }) => profiles.get(where.artistId) ?? null,
      upsert: async ({ where, create, update }) => {
        const current = profiles.get(where.artistId);
        const saved = current ? { ...current, ...update } : create;
        profiles.set(where.artistId, saved);
        return saved;
      }
    },
    auditEvent: { create: async ({ data }) => { audits.push(data); } }
  };
  const module = await Test.createTestingModule({
    controllers: [controllerMod.BookingProfilesController],
    providers: [
      profilesMod.BookingProfilesService,
      auditMod.AuditService,
      authMod.AuthService,
      signupPolicyMod.SignupPolicyService,
      guardMod.SessionAuthGuard,
      membershipMod.MembershipService,
      rolesMod.RolePolicyService,
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: signingKey }) },
      { provide: prismaMod.PrismaService, useValue: { client } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  function request(method, artistId, operatorId, payload) {
    const headers = { "x-artist-id": artistId };
    if (operatorId) {
      const now = Date.now();
      const currentArtistId = operatorId === member ? first : second;
      headers.cookie = `sb_session=${sessionMod.signSessionPayload({
        v: 1, operatorId, currentArtistId, iat: now, exp: now + 60_000
      }, signingKey)}`;
    }
    return app.inject({ method, url: "/booking-profile", headers, payload });
  }

  async function expectProfile(artistId, operatorId, homeCity) {
    const response = await request("GET", artistId, operatorId);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().profile, { ...profiles.get(artistId), artistId, homeCity });
  }

  async function expectSavedProfile(artistId, operatorId, homeCity) {
    const response = await request("PUT", artistId, operatorId, { homeCity });
    assert.equal(response.statusCode, 200);
    const { profile, ready, missing } = response.json();
    assert.deepEqual(profile, { ...profiles.get(artistId), artistId, homeCity });
    assert.equal(ready, false);
    assert.deepEqual(missing, ["at least one genre", "target capacity range", "booking pitch"]);
  }

  await expectProfile(first, member, "Test City");
  await expectProfile(second, member, "Example City");
  assert.equal((await request("GET", first, otherMember)).statusCode, 403);
  assert.equal((await request("GET", first)).statusCode, 401);
  assert.equal((await request("PUT", second, member, { homeCity: "Denied Test City" })).statusCode, 403);
  assert.equal((await request("PUT", first, otherMember, { homeCity: "Denied Example City" })).statusCode, 403);
  await expectProfile(first, member, "Test City");
  await expectProfile(second, member, "Example City");
  assert.deepEqual(audits, []);

  for (const payload of [{ preferredShowDays: [2, 2] }, { preferredShowDays: [7] }, { typicalDraw: 100_001 }]) {
    assert.equal((await request("PUT", first, member, payload)).statusCode, 400);
  }
  const nights = await request("PUT", first, member, { preferredShowDays: [2], typicalDraw: 0 });
  assert.equal(nights.statusCode, 200);
  assert.deepEqual(nights.json().profile.preferredShowDays, [2]);
  assert.equal(nights.json().profile.typicalDraw, 0);
  await expectSavedProfile(first, member, "Updated Test City");
  const saved = (await request("GET", first, member)).json().profile;
  assert.deepEqual(saved.preferredShowDays, [2]);
  assert.equal(saved.typicalDraw, 0);
  await expectProfile(first, member, "Updated Test City");
  await expectProfile(second, member, "Example City");

  await expectSavedProfile(second, otherMember, "Updated Example City");
  await expectProfile(first, member, "Updated Test City");
  await expectProfile(second, member, "Updated Example City");
  assert.deepEqual(audits.map(({ artistId, actorOperatorId, action }) => [artistId, actorOperatorId, action]), [
    [first, member, "booking_profile.saved"],
    [first, member, "booking_profile.saved"],
    [second, otherMember, "booking_profile.saved"]
  ]);
});
