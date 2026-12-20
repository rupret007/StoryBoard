import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { google } from "googleapis";
import controllerModule from "../dist/auth/auth.controller.js";
import authModule from "../dist/auth/auth.service.js";
import policyModule from "../dist/auth/signup-policy.service.js";
import envModule from "../dist/config/env.validation.js";
import onboardingModule from "../dist/memberships/onboarding.controller.js";

const { AuthController } = controllerModule;
const { AuthService, SignupNotAllowedError } = authModule;
const { SignupPolicyService } = policyModule;
const { validateEnv } = envModule;
const { OnboardingController } = onboardingModule;

const email = "operator@example.com";
const operator = { id: "test-operator", email, name: null };
const verified = { email, emailVerified: true };
const baseEnv = {
  DATABASE_URL: "example",
  REDIS_URL: "example",
  SESSION_SECRET: "example-fixture",
  WEB_URL: "https://example.com",
  GOOGLE_CLIENT_ID: "example-client",
  GOOGLE_CLIENT_SECRET: "example-client-fixture"
};

function policyFixture({ env, invite, artists = 1, memberships = 0 } = {}) {
  const config = new ConfigService(validateEnv({ ...baseEnv, ...env }));
  const prisma = { client: {
    artistMembershipInvite: {
      async findFirst({ where }) {
        return invite && invite.email === where.email && invite.status === where.status
          && invite.revokedAt === where.revokedAt && invite.acceptedAt === where.acceptedAt
          && invite.expiresAt > where.expiresAt.gt ? { id: "test-invite" } : null;
      }
    },
    artist: { count: async () => artists },
    artistMembership: {
      async count(query) {
        assert.deepEqual(query, { where: { operatorId: operator.id } });
        return memberships;
      }
    }
  } };
  return { config, prisma, policy: new SignupPolicyService(config, prisma) };
}

function pendingInvite(fields) {
  return {
    email,
    status: "pending",
    revokedAt: null,
    acceptedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    ...fields
  };
}

test("sign-up mode defaults to invite-only and validation rejects unknown modes and invalid bootstrap emails", () => {
  assert.equal(validateEnv(baseEnv).SIGNUP_MODE, "invite_only");
  assert.equal(validateEnv(baseEnv).BOOTSTRAP_OWNER_EMAIL, undefined);
  assert.equal(validateEnv({ ...baseEnv, SIGNUP_MODE: "allowlist" }).SIGNUP_MODE, "allowlist");
  assert.equal(validateEnv({ ...baseEnv, SIGNUP_MODE: "open" }).SIGNUP_MODE, "open");
  assert.throws(() => validateEnv({ ...baseEnv, SIGNUP_MODE: "invite" }), /SIGNUP_MODE/);
  for (const value of ["not-an-email", "owner@", "two words@example.com"]) {
    assert.throws(() => validateEnv({ ...baseEnv, BOOTSTRAP_OWNER_EMAIL: value }), /BOOTSTRAP_OWNER_EMAIL/);
  }
  // A blank line in .env means unset (no bootstrap), not a boot failure.
  for (const value of ["", "   "]) {
    assert.equal(validateEnv({ ...baseEnv, BOOTSTRAP_OWNER_EMAIL: value }).BOOTSTRAP_OWNER_EMAIL, undefined);
  }
});

test("invite-only registration requires verified email even with a pending invite", async () => {
  const { policy } = policyFixture({ invite: pendingInvite() });
  for (const emailVerified of [false, undefined, "true"]) {
    assert.equal(await policy.mayCreateOperator({ email, emailVerified }), false);
  }
  assert.equal(await policy.mayCreateOperator({ ...verified, email: "  Operator@Example.COM " }), true);
});

test("invite-only registration requires a matching invite that is pending, unexpired, and unused", async () => {
  for (const fields of [
    { email: "other@example.com" },
    { expiresAt: new Date(Date.now() - 60_000) },
    { status: "expired" },
    { status: "revoked" },
    { status: "accepted" },
    { revokedAt: new Date() },
    { acceptedAt: new Date() }
  ]) {
    const { policy } = policyFixture({ invite: pendingInvite(fields) });
    assert.equal(await policy.mayCreateOperator(verified), false);
  }
});

test("only the matching bootstrap owner can register or create a first workspace on an empty instance", async () => {
  const env = { BOOTSTRAP_OWNER_EMAIL: "  Operator@Example.COM " };
  const empty = policyFixture({ env, artists: 0 }).policy;
  assert.equal(await empty.mayCreateOperator(verified), true);
  assert.equal(await empty.mayCreateOperator({ ...verified, emailVerified: false }), false);
  assert.equal(await empty.mayCreateFirstWorkspace(operator), true);
  for (const { policy, identity } of [
    { ...policyFixture({ artists: 0 }), identity: { email } },
    { ...policyFixture({ env, artists: 0 }), identity: { email: "other@example.com" } },
    { ...policyFixture({ env, artists: 1 }), identity: { email } }
  ]) {
    assert.equal(await policy.mayCreateOperator({ ...identity, emailVerified: true }), false);
    assert.equal(await policy.mayCreateFirstWorkspace(identity), false);
  }
});

test("an invitation grants registration but does not authorize creating a workspace", async () => {
  const { policy } = policyFixture({ invite: pendingInvite() });
  assert.equal(await policy.mayCreateOperator(verified), true);
  assert.equal(await policy.mayCreateFirstWorkspace(operator), false);
});

test("open mode allows verified registration and first-workspace creation", async () => {
  const { policy } = policyFixture({ env: { SIGNUP_MODE: "open" } });
  assert.equal(policy.mode(), "open");
  assert.equal(await policy.mayCreateOperator(verified), true);
  assert.equal(await policy.mayCreateOperator({ ...verified, emailVerified: false }), false);
  assert.equal(await policy.mayCreateFirstWorkspace(operator), true);
});

test("allowlist lets a verified operator register and open the first-workspace form", async () => {
  const { policy, prisma } = policyFixture({ env: { SIGNUP_MODE: "allowlist" } });
  prisma.client.cohortInviteCode = {
    fields: { maxUses: "maxUses" },
    findFirst: async () => null
  };
  assert.equal(policy.mode(), "allowlist");
  assert.equal(await policy.mayCreateOperator(verified), true);
  assert.equal(await policy.mayCreateOperator({ ...verified, emailVerified: false }), false);
  assert.equal(await policy.mayCreateFirstWorkspace(operator), false);
  const controller = new OnboardingController({}, policy, prisma);
  assert.deepEqual(await controller.eligibility(operator), {
    signupMode: "allowlist", canCreateFirstWorkspace: true
  });
});

function googleLogin(t, { existing, invite, emailVerified }) {
  const { config, prisma, policy } = policyFixture({ invite });
  const signup = t.mock.method(policy, "mayCreateOperator");
  const oauth = google.auth.OAuth2.prototype;
  t.mock.method(oauth, "getToken", async () => ({ tokens: { id_token: "example-id-token" } }));
  t.mock.method(oauth, "verifyIdToken", async () => ({
    getPayload: () => ({
      sub: "example-google-sub",
      email: " Operator@Example.COM ",
      name: " Example Operator ",
      email_verified: emailVerified
    })
  }));
  prisma.client.operator = {
    async findUnique({ where }) {
      assert.deepEqual(where, { googleSub: "example-google-sub" });
      return existing ? operator : null;
    },
    create: t.mock.fn(),
    update: t.mock.fn(async ({ data }) => ({ ...operator, ...data })),
    upsert: t.mock.fn(async ({ create }) => ({ id: operator.id, ...create }))
  };
  const reply = {
    setCookie: t.mock.fn(),
    code(status) { assert.equal(status, 302); return this; },
    redirect(url) { return url; },
    clearCookie() {}
  };
  return {
    auth: new AuthService(config, prisma, policy),
    config,
    signup,
    database: prisma.client.operator,
    reply
  };
}

test("an established Google subject can still sign in without passing the sign-up policy", async (t) => {
  const { auth, signup, database, reply } = googleLogin(t, { existing: true, emailVerified: false });
  const result = await auth.completeGoogleOperatorLogin("test-code", reply);
  assert.deepEqual(result, { ...operator, name: "Example Operator" });
  assert.deepEqual(database.update.mock.calls[0].arguments, [{
    where: { googleSub: "example-google-sub" },
    data: { email, name: "Example Operator" }
  }]);
  assert.equal(signup.mock.callCount(), 0);
  assert.equal(database.upsert.mock.callCount(), 0);
  assert.equal(reply.setCookie.mock.calls[0].arguments[0], "sb_session");
});

test("a verified Google invitee can create an operator and receive a session", async (t) => {
  const { auth, database, reply } = googleLogin(t, { invite: pendingInvite(), emailVerified: true });
  assert.deepEqual(await auth.completeGoogleOperatorLogin("test-code", reply), {
    ...operator, name: "Example Operator"
  });
  assert.deepEqual(database.upsert.mock.calls[0].arguments[0].create, {
    email, name: "Example Operator", googleSub: "example-google-sub"
  });
  assert.equal(reply.setCookie.mock.calls[0].arguments[0], "sb_session");
});

test("a refused Google sign-up does not write an operator or a session and preserves invite context", async (t) => {
  const { auth, config, database, reply } = googleLogin(t, { emailVerified: true });
  await assert.rejects(() => auth.completeGoogleOperatorLogin("test-code", reply), SignupNotAllowedError);
  const controller = new AuthController(auth, config, {}, {});
  const invite = "a".repeat(43);
  for (const token of [undefined, invite]) {
    const request = {
      cookies: { sb_operator_oauth_state: "signed-context" },
      unsignCookie: () => ({ valid: true, value: JSON.stringify({ state: "test-state", invite: token }) })
    };
    const destination = await controller.googleCallback("test-code", "test-state", undefined, request, reply);
    assert.equal(destination, token
      ? `https://example.com/onboarding?invite=${invite}&authError=not_invited`
      : "https://example.com/login?authError=not_invited");
  }
  assert.equal(database.create.mock.callCount(), 0);
  assert.equal(database.update.mock.callCount(), 0);
  assert.equal(database.upsert.mock.callCount(), 0);
  assert.equal(reply.setCookie.mock.callCount(), 0);
});

test("Google's unverified email cannot register even when a pending invite matches", async (t) => {
  const { auth, signup, database, reply } = googleLogin(t, { invite: pendingInvite(), emailVerified: false });
  await assert.rejects(() => auth.completeGoogleOperatorLogin("test-code", reply), SignupNotAllowedError);
  assert.deepEqual(signup.mock.calls[0].arguments, [{ email, emailVerified: false }]);
  assert.equal(database.create.mock.callCount(), 0);
  assert.equal(database.upsert.mock.callCount(), 0);
  assert.equal(reply.setCookie.mock.callCount(), 0);
});

test("the onboarding controller forbids first-workspace creation for a non-bootstrap invitee", async (t) => {
  const { policy, prisma } = policyFixture({ invite: pendingInvite() });
  const createFirstArtist = t.mock.fn();
  const controller = new OnboardingController({ createFirstArtist }, policy, prisma);
  await assert.rejects(() => controller.createArtist({ name: "Test Band" }, operator, {}), {
    name: "ForbiddenException",
    message: "BandDuder is invite-only. Ask a band owner to send you an invitation link."
  });
  assert.equal(createFirstArtist.mock.callCount(), 0);
  assert.deepEqual(await controller.eligibility(operator), {
    signupMode: "invite_only", canCreateFirstWorkspace: false
  });
});

test("onboarding eligibility also requires the signed-in operator to have zero memberships", async () => {
  for (const memberships of [0, 1]) {
    const { policy, prisma } = policyFixture({ env: { SIGNUP_MODE: "open" }, memberships });
    const controller = new OnboardingController({}, policy, prisma);
    assert.deepEqual(await controller.eligibility(operator), {
      signupMode: "open", canCreateFirstWorkspace: memberships === 0
    });
  }
});
