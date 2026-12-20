import "reflect-metadata";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

const testDatabaseUrl = requireTestDatabaseUrl();
process.env.DATABASE_URL = testDatabaseUrl;

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href);
  return module.default ?? module;
};

const [{ createPrismaClient }, { SignupPolicyService }, { WaitlistService }, { AuditService }, { OnboardingService }, { hashOpaqueToken }] =
  await Promise.all([
    load("lib/prisma.js"),
    load("auth/signup-policy.service.js"),
    load("waitlist/waitlist.service.js"),
    load("audit/audit.service.js"),
    load("memberships/onboarding.service.js"),
    load("auth/opaque-token.js")
  ]);

const client = createPrismaClient();
const prisma = { client };
const audit = new AuditService(prisma);
const waitlist = new WaitlistService(prisma, audit);
const policy = new SignupPolicyService({ getOrThrow: () => "allowlist", get: () => undefined }, prisma);

before(async () => {
  await client.$connect();
});

after(async () => {
  await client.$disconnect();
});

test("database integration: cohort codes store hashes, bind emails, and honor maxUses under concurrent claims", async () => {
  const suffix = randomUUID();
  const admin = await client.operator.create({ data: { email: `cohort-admin-${suffix}@test.invalid` } });
  const invited = await client.waitlistSignup.create({ data: { email: `invited-${suffix}@test.invalid` } });
  const issued = await waitlist.createCohort({
    name: `Pilot ${suffix}`,
    waitlistSignupIds: [invited.id]
  }, admin.id);
  const plaintext = issued.codes[0].code;
  const stored = await client.cohortInviteCode.findMany({ where: { cohortId: issued.cohortId } });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].codeHash, hashOpaqueToken(plaintext));
  assert.equal(JSON.stringify(stored).includes(plaintext), false);

  assert.equal(await policy.mayCreateFirstWorkspace({ email: invited.email, cohortCode: plaintext }), true);
  assert.equal(await policy.mayCreateFirstWorkspace({ email: `other-${suffix}@test.invalid`, cohortCode: plaintext }), false);

  const claims = await Promise.allSettled([
    client.$transaction((tx) => policy.claimFirstWorkspace(tx, invited.email, plaintext), { isolationLevel: "Serializable" }),
    client.$transaction((tx) => policy.claimFirstWorkspace(tx, invited.email, plaintext), { isolationLevel: "Serializable" })
  ]);
  assert.equal(claims.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal((await client.cohortInviteCode.findUnique({ where: { id: stored[0].id } })).usedCount, 1);

  await assert.rejects(
    () => client.cohortInviteCode.update({ where: { id: stored[0].id }, data: { usedCount: 2 } }),
    /cohort_invite_codes_usage_check|check constraint/i
  );

  const owner = await client.operator.create({ data: { email: `existing-${suffix}@test.invalid` } });
  const band = await client.artist.create({ data: { name: "Existing Band", slug: `existing-${suffix}` } });
  await client.artistMembership.create({ data: { operatorId: owner.id, artistId: band.id, role: "owner" } });
  const sessions = [];
  const onboarding = new OnboardingService(prisma, audit, {
    newSessionPayload: (operatorId, artistId) => ({ operatorId, artistId }),
    applySessionCookie: (_reply, payload) => sessions.push(payload)
  }, policy);
  const extra = await onboarding.createAdditionalArtist({
    operatorId: owner.id, actorLabel: owner.email, name: `Second ${suffix}`, sourceArtistId: band.id, reply: {}
  });
  assert.notEqual(extra.artistId, band.id);
  assert.equal((await client.cohortInviteCode.findUnique({ where: { id: stored[0].id } })).usedCount, 1);

  await client.cohortInviteCode.deleteMany({ where: { cohortId: issued.cohortId } });
  await client.waitlistCohort.delete({ where: { id: issued.cohortId } });
  await client.waitlistSignup.delete({ where: { id: invited.id } });
});
