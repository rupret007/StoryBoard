import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { ConfigService } from "@nestjs/config";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};

const { SignupPolicyService } = await load("auth/signup-policy.service.js");
const { WaitlistService } = await load("waitlist/waitlist.service.js");
const { WaitlistController } = await load("waitlist/waitlist.controller.js");
const { OnboardingController } = await load("memberships/onboarding.controller.js");
const { OnboardingService } = await load("memberships/onboarding.service.js");
const { hashOpaqueToken } = await load("auth/opaque-token.js");

const email = "operator@example.com";
const code = "cohort-code-value";
const hash = (value) => createHash("sha256").update(value, "utf8").digest("hex");

function policy(env, prisma) {
  return new SignupPolicyService(new ConfigService({ SIGNUP_MODE: "allowlist", ...env }), prisma);
}

test("allowlist claims hash the presented code and bind email-restricted codes", async () => {
  const rows = [{
    id: "code-1",
    codeHash: hashOpaqueToken(code),
    maxUses: 1,
    usedCount: 0,
    expiresAt: new Date(Date.now() + 60_000),
    waitlistSignupId: "signup-1",
    waitlistSignup: { email }
  }];
  const prisma = { client: {
    cohortInviteCode: {
      fields: { maxUses: "maxUses" },
      findFirst: async ({ where }) => rows.find((row) =>
        row.codeHash === where.codeHash && row.expiresAt > where.expiresAt.gt && row.usedCount < row.maxUses
        && (row.waitlistSignupId === null || row.waitlistSignup.email === where.OR[1].waitlistSignup.email)
      ) ?? null
    }
  } };
  const service = policy({}, prisma);
  assert.equal(await service.mayCreateFirstWorkspace({ email, cohortCode: code }), true);
  assert.equal(await service.mayCreateFirstWorkspace({ email: "other@example.com", cohortCode: code }), false);
  assert.equal(await service.mayCreateFirstWorkspace({ email, cohortCode: "wrong-code" }), false);
  assert.equal(hashOpaqueToken(code), hash(code));
});

test("concurrent first-workspace claims cannot spend more uses than maxUses", async () => {
  let usedCount = 0;
  const maxUses = 1;
  let chain = Promise.resolve();
  const tx = {
    cohortInviteCode: {
      fields: { maxUses: "maxUses" },
      updateMany: ({ where }) => {
        const run = chain.then(() => {
          const valid = where.codeHash === hashOpaqueToken(code) && usedCount < maxUses;
          if (!valid) return { count: 0 };
          usedCount += 1;
          return { count: 1 };
        });
        chain = run.then(() => undefined, () => undefined);
        return run;
      }
    }
  };
  const service = policy({}, { client: {} });
  const results = await Promise.allSettled([
    service.claimFirstWorkspace(tx, email, code),
    service.claimFirstWorkspace(tx, email, code)
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal(usedCount, 1);
});

test("issued cohort codes persist only hashes and never write the plaintext code", async () => {
  const writes = [];
  const prisma = { client: {
    $transaction: async (work) => work(prisma.client),
    waitlistSignup: { count: async () => 1 },
    waitlistCohort: { create: async ({ data }) => ({ id: "cohort-1", ...data }) },
    cohortInviteCode: { createMany: async ({ data }) => { writes.push(...data); } }
  } };
  const audit = { log: async (entry) => {
    assert.equal(JSON.stringify(entry.metadata).includes("code"), false);
  } };
  const issued = await new WaitlistService(prisma, audit).createCohort({
    name: "Pilot", count: 2, maxUses: 3, expiresInDays: 7
  }, "admin-1");
  assert.equal(issued.codes.length, 2);
  assert.equal(writes.length, 2);
  for (const [index, row] of writes.entries()) {
    assert.equal(row.codeHash, hashOpaqueToken(issued.codes[index].code));
    assert.equal("code" in row, false);
    assert.equal(row.maxUses, 3);
  }
});

test("platform waitlist cohort issuance stays admin-only", async () => {
  const controller = new WaitlistController(
    { createCohort: async () => ({ ok: true }) },
    { get: (key) => key === "PLATFORM_ADMIN_EMAIL" ? "admin@example.com" : undefined }
  );
  await assert.rejects(
    () => controller.createCohort({ name: "Pilot" }, { id: "op-1", email: "member@example.com" }),
    { name: "ForbiddenException", message: "Platform admin access required" }
  );
  assert.deepEqual(
    await controller.createCohort({ name: "Pilot" }, { id: "admin-1", email: "admin@example.com" }),
    { ok: true }
  );
});

test("allowlist first-workspace creation refuses a missing code before writing", async () => {
  const createFirstArtist = async () => assert.fail("workspace write must not start");
  const controller = new OnboardingController(
    { createFirstArtist },
    policy({}, { client: {} }),
    { client: { artistMembership: { count: async () => 0 } } }
  );
  await assert.rejects(
    () => controller.createArtist({ name: "New Band" }, { id: "op-1", email }, {}),
    { name: "ForbiddenException", message: "Enter a valid, unexpired cohort code for your account." }
  );
});

test("creating an additional workspace does not spend a cohort code", async () => {
  let claimed = 0;
  const prisma = { client: {
    $transaction: async (work) => work({
      artistMembership: {
        findUnique: async () => ({ role: "owner" }),
        count: async () => 1,
        create: async ({ data }) => ({ id: "membership-1", ...data })
      },
      artist: {
        findUnique: async () => null,
        create: async ({ data }) => ({ id: "band-2", ...data })
      }
    }),
    artistMembership: { count: async () => 1 }
  } };
  const service = new OnboardingService(
    prisma,
    { log: async () => ({}) },
    { newSessionPayload: () => ({}), applySessionCookie() {} },
    { claimFirstWorkspace: async () => { claimed += 1; } }
  );
  await service.createAdditionalArtist({
    operatorId: "op-1", actorLabel: email, name: "Second band", sourceArtistId: "band-1", reply: {}
  });
  assert.equal(claimed, 0);
});

test("cohort invite storage and claims keep the Round 7 allowlist invariants", () => {
  const migrationsDir = new URL("../../../prisma/migrations/", import.meta.url);
  const cohortMigrations = readdirSync(migrationsDir).filter((name) => name.endsWith("_waitlist_cohorts"));
  assert.equal(cohortMigrations.length, 1);
  const migration = readFileSync(new URL(`${cohortMigrations[0]}/migration.sql`, migrationsDir), "utf8");
  const schema = readFileSync(new URL("../../../prisma/schema.prisma", import.meta.url), "utf8");
  const waitlist = readFileSync(new URL("../src/waitlist/waitlist.service.ts", import.meta.url), "utf8");
  const policySource = readFileSync(new URL("../src/auth/signup-policy.service.ts", import.meta.url), "utf8");
  const onboarding = readFileSync(new URL("../src/memberships/onboarding.service.ts", import.meta.url), "utf8");
  assert.doesNotMatch(migration, /\bDROP\b/i);
  assert.match(migration, /"codeHash" TEXT NOT NULL/);
  assert.doesNotMatch(migration, /"code" TEXT/);
  assert.match(migration, /CHECK \("maxUses" > 0 AND "usedCount" BETWEEN 0 AND "maxUses"\)/);
  assert.match(schema, /codeHash\s+String\s+@unique/);
  assert.doesNotMatch(schema, /model CohortInviteCode \{[\s\S]*?\n  code\s+String/);
  assert.match(waitlist, /codeHash: hashOpaqueToken\(code\)/);
  assert.match(policySource, /usedCount: \{ lt: db\.cohortInviteCode\.fields\.maxUses \}/);
  assert.match(policySource, /data: \{ usedCount: \{ increment: 1 \} \}/);
  assert.match(onboarding, /await this\.signupPolicy\.claimFirstWorkspace\(tx, actorLabel, input\.cohortCode\);/);
  assert.match(onboarding, /isolationLevel: "Serializable"/);
  const controller = readFileSync(new URL("../src/memberships/onboarding.controller.ts", import.meta.url), "utf8");
  assert.match(controller, /this\.signupPolicy\.mode\(\) === "allowlist"/);
  assert.match(controller, /mayCreateFirstWorkspace\(operator\)/);
});
