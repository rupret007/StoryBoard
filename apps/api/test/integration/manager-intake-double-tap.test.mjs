import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { test } from "node:test";
import { URL } from "node:url";
import { ServiceUnavailableException } from "@nestjs/common";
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

test("four setup completions at once for one new band never answer Internal server error", (t) => checkIntake(t, 1));
test("four setup completions across two API instances save the lineup once", (t) => checkIntake(t, 2));

test("four setup completions across instances see the winner when Postgres defaults to repeatable read", async (t) => {
  const original = process.env.DATABASE_URL;
  const url = new URL(original);
  url.searchParams.set("options", "-c default_transaction_isolation=repeatable\\ read");
  process.env.DATABASE_URL = url.href;
  try {
    await checkIntake(t, 2);
  } finally {
    process.env.DATABASE_URL = original;
  }
});

test("four setup completions across instances with a short Postgres lock timeout still save once", async (t) => {
  const original = process.env.DATABASE_URL;
  const url = new URL(original);
  url.searchParams.set("options", "-c lock_timeout=50ms");
  process.env.DATABASE_URL = url.href;
  try {
    const timedOut = Promise.withResolvers();
    await checkIntake(t, 2, (apps) => {
      // Hold the winning transaction open until the contender actually times out.
      for (const app of apps) {
        const service = app.get(ManagerService);
        const ensurePlan = service.ensurePlan.bind(service);
        const putProfile = service.putProfile.bind(service);
        t.mock.method(service, "ensurePlan", async (...args) => {
          await timedOut.promise;
          return ensurePlan(...args);
        });
        t.mock.method(service, "putProfile", async (...args) => {
          try {
            return await putProfile(...args);
          } catch (error) {
            timedOut.resolve(error);
            throw error;
          }
        });
      }
    });
    assert.equal((await timedOut.promise).meta.driverAdapterError.cause.originalCode, "55P03");
  } finally {
    process.env.DATABASE_URL = original;
  }
});

async function intakeFixture(t, instanceCount) {
  const client = createPrismaClient();
  const artistId = `test-intake-double-tap-${randomUUID()}`;
  const operatorIds = [];
  const apps = [];
  t.after(async () => {
    try {
      await Promise.all(apps.map((app) => app.close()));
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
  for (let i = 0; i < instanceCount; i++) {
    const module = await Test.createTestingModule({
      controllers: [ManagerController],
      providers: [
        { provide: AuthService, useValue: new AuthService(config, prisma, null) },
        { provide: MembershipService, useValue: new MembershipService(prisma) },
        { provide: RolePolicyService, useValue: new RolePolicyService(prisma) },
        { provide: ManagerService, useValue: new ManagerService(prisma, audit, config, new ApprovalsService(prisma, audit, { resolveForArtist: async () => mockAdapters }, { enqueueApprovalNotify: async () => undefined })) }
      ]
    }).compile();
    const app = await module.createNestApplication(new FastifyAdapter(), { logger: false });
    await app.init();
    apps.push(app);
  }

  const cookieFor = (operatorId) => `${SESSION_COOKIE_NAME}=${signSessionPayload({
    v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 300_000
  }, sessionSecret)}`;
  const complete = (cookie, app = apps[0]) => app.inject({
    method: "POST", url: "/manager/intake/complete", headers: { cookie },
    payload: { profile, members }
  });

  const [ownerCookie, memberCookie] = operatorIds.map(cookieFor);
  return { client, artistId, apps, complete, ownerCookie, memberCookie };
}

test("a failed starter plan leaves setup retryable without duplicating the lineup", async (t) => {
  const { client, artistId, apps, complete, ownerCookie } = await intakeFixture(t, 1);
  t.mock.method(apps[0].get(ManagerService), "ensurePlan", async () => {
    throw new ServiceUnavailableException("Plan temporarily unavailable");
  }, { times: 1 });

  assert.equal((await complete(ownerCookie)).statusCode, 503);
  const retry = await complete(ownerCookie);
  assert.equal(retry.statusCode, 201, retry.body);
  await assertSavedOnce(client, artistId);
});

test("another instance only reports setup saved once the plan is visible", async (t) => {
  const { client, artistId, apps, complete, ownerCookie, memberCookie } = await intakeFixture(t, 2);
  const manager = apps[0].get(ManagerService);
  const ensurePlan = manager.ensurePlan.bind(manager);
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.mock.method(manager, "ensurePlan", async (...args) => {
    started.resolve();
    await resume.promise;
    return ensurePlan(...args);
  });
  const first = Promise.resolve(complete(ownerCookie));
  await Promise.race([started.promise, first.then((response) => assert.fail(response.body))]);
  // Observe the committed profile from B while A is paused, then let A finish.
  const otherManager = apps[1].get(ManagerService);
  const putProfile = otherManager.putProfile.bind(otherManager);
  let visibleDuringSave;
  t.mock.method(otherManager, "putProfile", async (...args) => {
    visibleDuringSave = await otherManager.profile(artistId);
    resume.resolve();
    return putProfile(...args);
  });
  const second = complete(memberCookie, apps[1]).then(async (response) => ({
    response, goals: await client.managerGoal.count({ where: { artistId } })
  }));
  const [saved, other] = await Promise.all([first, second]);
  assert.equal(saved.statusCode, 201);
  assert.equal(other.response.statusCode, 409);
  assert.match(other.response.json().message, /setup is already saved/i);
  assert.equal(other.goals, managerPlanTemplate(profile.bandMode).goals.length);
  assert.equal(visibleDuringSave, null);
});

async function checkIntake(t, instanceCount, beforeSubmit) {
  const { client, artistId, apps, complete, ownerCookie, memberCookie } = await intakeFixture(t, instanceCount);
  beforeSubmit?.(apps);
  // One member double-tapping and a second member pressing at the same moment.
  const responses = await Promise.all([complete(ownerCookie), complete(ownerCookie), complete(memberCookie, apps.at(-1)), complete(ownerCookie, apps.at(-1))]);

  for (const response of responses) {
    assert.notEqual(response.statusCode, 500, `Internal server error: ${response.body}`);
    assert.ok([201, 409].includes(response.statusCode), `unexpected ${response.statusCode}: ${response.body}`);
  }
  if (instanceCount === 1) {
    assert.equal(responses.filter((response) => response.statusCode === 201).length, 4, "the same setup sent again saves once and answers the same brief");
  } else {
    assert.ok(responses.some((response) => response.statusCode === 201));
    for (const response of responses.filter((response) => response.statusCode === 409)) {
      assert.match(response.json().message, /setup is already saved/i);
    }
  }

  await assertSavedOnce(client, artistId);
}

async function assertSavedOnce(client, artistId) {
  const template = managerPlanTemplate(profile.bandMode);
  assert.equal(await client.managerGoal.count({ where: { artistId } }), template.goals.length, "one 90-day plan, saved once");
  assert.equal(await client.managerInitiative.count({ where: { artistId } }), template.goals.length);
  assert.equal(await client.task.count({ where: { artistId } }), template.goals.reduce((total, goal) => total + goal.initiative.tasks.length, 0));
  assert.equal(await client.bandMember.count({ where: { artistId } }), members.length, "no member saved twice");
  assert.equal(await client.artistOperatingProfile.count({ where: { artistId, intakeCompletedAt: { not: null } } }), 1);
}
