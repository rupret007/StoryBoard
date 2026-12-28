import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

async function load(path) {
  const module = await import(`../../dist/${path}.js`);
  return module.default ?? module;
}

const [
  { createPrismaClient }, { AuditService }, { AuthService }, { SESSION_COOKIE_NAME, signSessionPayload },
  { MembershipService }, { RolePolicyService }, { ApprovalsService }, { mockAdapters },
  { ManagerController }, { ManagerService }, { managerPlanTemplate }
] = await Promise.all([
  load("lib/prisma"), load("audit/audit.service"), load("auth/auth.service"), load("auth/session-cookie"),
  load("auth/membership.service"), load("auth/role-policy.service"), load("approvals/approvals.service"),
  load("integrations/adapters/mock/mock-adapters"), load("manager/manager.controller"),
  load("manager/manager.service"), load("manager/manager-plan")
]);

const profile = {
  bandMode: "hybrid", homeCity: "Chicago", homeRegion: "IL", homeCountry: "US", genres: ["rock"],
  revenueSources: [], currentAssets: [], constraints: ["Weeknight work schedules"], educationTopics: [],
  currency: "USD", twelveMonthAmbition: "Release an EP and book six profitable shows",
  communicationCadence: "weekly", decisionStyle: "guided"
};
const members = [
  { name: "Alex", instruments: ["guitar"], roles: ["bandleader"], active: true },
  { name: "Morgan", instruments: ["drums"], roles: ["production"], active: true }
];

test("four setup completions at once for one new band never answer Internal server error", async (t) => {
  const client = createPrismaClient();
  const artistId = `test-intake-double-tap-${randomUUID()}`;
  const operatorIds = [];
  let app;
  t.after(async () => {
    try {
      await app?.close();
      await client.auditEvent.deleteMany({ where: { artistId } });
      await client.artist.deleteMany({ where: { id: artistId } });
      await client.operator.deleteMany({ where: { id: { in: operatorIds } } });
    } finally {
      await client.$disconnect();
    }
  });

  await client.artist.create({ data: { id: artistId, slug: artistId, name: "Example Double Tap" } });
  for (const role of ["owner", "member"]) {
    const { id } = await client.operator.create({ data: { email: `${role}-${artistId}@example.test` } });
    operatorIds.push(id);
    await client.artistMembership.create({ data: { artistId, operatorId: id, role } });
  }

  const prisma = { client };
  const audit = new AuditService(prisma);
  const sessionSecret = randomUUID();
  const config = {
    get: (key) => ({ OPENAI_ENABLED: false })[key],
    getOrThrow: (key) => { assert.equal(key, "SESSION_SECRET"); return sessionSecret; }
  };
  const module = await Test.createTestingModule({
    controllers: [ManagerController],
    providers: [
      { provide: AuthService, useValue: new AuthService(config, prisma, null) },
      { provide: MembershipService, useValue: new MembershipService(prisma) },
      { provide: RolePolicyService, useValue: new RolePolicyService(prisma) },
      { provide: ManagerService, useValue: new ManagerService(prisma, audit, config, new ApprovalsService(prisma, audit, { resolveForArtist: async () => mockAdapters }, { enqueueApprovalNotify: async () => undefined })) }
    ]
  }).compile();
  app = await module.createNestApplication(new FastifyAdapter(), { logger: false });
  await app.init();

  const cookieFor = (operatorId) => `${SESSION_COOKIE_NAME}=${signSessionPayload({
    v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 300_000
  }, sessionSecret)}`;
  const complete = (cookie) => app.inject({
    method: "POST", url: "/manager/intake/complete", headers: { cookie },
    payload: { profile, members }
  });

  // One member double-tapping and a second member pressing at the same moment.
  const [ownerCookie, memberCookie] = operatorIds.map(cookieFor);
  const responses = await Promise.all([complete(ownerCookie), complete(ownerCookie), complete(memberCookie), complete(ownerCookie)]);

  for (const response of responses) {
    assert.notEqual(response.statusCode, 500, `Internal server error: ${response.body}`);
    assert.ok([201, 409].includes(response.statusCode), `unexpected ${response.statusCode}: ${response.body}`);
  }
  assert.equal(responses.filter((response) => response.statusCode === 201).length, 4, "the same setup sent again saves once and answers the same brief");

  const template = managerPlanTemplate(profile.bandMode);
  assert.equal(await client.managerGoal.count({ where: { artistId } }), template.goals.length, "one 90-day plan, saved once");
  assert.equal(await client.managerInitiative.count({ where: { artistId } }), template.goals.length);
  assert.equal(await client.task.count({ where: { artistId } }), template.goals.reduce((total, goal) => total + goal.initiative.tasks.length, 0));
  assert.equal(await client.bandMember.count({ where: { artistId } }), members.length, "no member saved twice");
  assert.equal(await client.artistOperatingProfile.count({ where: { artistId, intakeCompletedAt: { not: null } } }), 1);
});
