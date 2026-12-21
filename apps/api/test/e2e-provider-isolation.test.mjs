import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { buildE2eEnvironment } from "../../../scripts/e2e-environment.mjs";
import { assertZeroProviderCalls } from "../../../scripts/test/helpers/nock-zero-call.mjs";

const require = createRequire(import.meta.url);
const { buildAdapterRegistry, providerModes } = require("../dist/integrations/build-registry.js");
const { validateEnv } = require("../dist/config/env.validation.js");
const { MembershipService } = require("../dist/auth/membership.service.js");

test("browser environment selects only mock adapters and disables provider automation", () => {
  const inherited = {
    NODE_ENV: "development",
    STRIPE_SECRET_KEY: "synthetic", STRIPE_PRO_PRICE_ID: "synthetic", STRIPE_WEBHOOK_SECRET: "synthetic",
    DATABASE_URL: "postgresql://localhost/storyboard_test",
    REDIS_URL: "redis://localhost:6379",
    SESSION_SECRET: "synthetic-test-session-secret",
    GOOGLE_CLIENT_ID: "synthetic-live-client",
    GOOGLE_CLIENT_SECRET: "synthetic-live-secret",
    GOOGLE_OAUTH_REFRESH_TOKEN: "synthetic-live-refresh",
    BANDSINTOWN_APP_ID: "synthetic-live-discovery",
    TICKETMASTER_API_KEY: "synthetic-live-discovery",
    TELEGRAM_BOT_TOKEN: "synthetic-live-telegram",
    OPENAI_ENABLED: "true",
    OPENAI_API_KEY: "synthetic-live-openai",
    BOOKING_ADVISOR_AUTOMATION_ENABLED: "true",
    GMAIL_REPLY_SYNC_ENABLED: "true",
    ENABLE_QUEUE_WORKER: "true"
  };
  const env = validateEnv(buildE2eEnvironment(inherited));
  assert.equal(env.STRIPE_SECRET_KEY, undefined);
  assert.equal(env.STRIPE_WEBHOOK_SECRET, undefined);
  assert.equal(env.STRIPE_PRO_PRICE_ID, "");
  assert.deepEqual(providerModes(buildAdapterRegistry(env)), {
    gmail: "mock", calendar: "mock", drive: "mock", bandsintown: "mock",
    ticketmaster: "mock", youtube: "mock", spotify: "mock"
  });
  assert.equal(env.TELEGRAM_BOT_TOKEN, "");
  assert.equal(env.OPENAI_ENABLED, false);
  assert.equal(env.GMAIL_REPLY_SYNC_ENABLED, false);
  assert.equal(env.BOOKING_ADVISOR_AUTOMATION_ENABLED, false);
  assert.equal(env.ENABLE_QUEUE_WORKER, "false");
  assert.equal(env.SYSTEM_MAIL_HTTP_URL, undefined);
  assert.equal(env.SYSTEM_MAIL_HTTP_TOKEN, undefined);
  assert.equal(env.SYSTEM_MAIL_FROM, undefined);
});

test("foreign approval HTTP requests make zero provider calls and never echo credentials", async t => {
  const { Module } = require("@nestjs/common");
  const { NestFactory } = require("@nestjs/core");
  const { FastifyAdapter } = require("@nestjs/platform-fastify");
  const { ApprovalsController } = require("../dist/approvals/approvals.controller.js");
  const { AuthService } = require("../dist/auth/auth.service.js");
  const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
  const { ApprovalsService } = require("../dist/approvals/approvals.service.js");
  const seen = [];
  const membership = new MembershipService({ client: { artistMembership: {
    findUnique: async ({ where }) => { seen.push(where.operatorId_artistId); return null; }
  } } });
  class TestModule {}
  Module({
    controllers: [ApprovalsController],
    providers: [
      { provide: AuthService, useValue: {
        parseSessionFromRequest: () => ({ operatorId: "operator-a" }),
        loadOperatorOrThrow: () => ({ id: "operator-a" }), isDevBypassSession: () => false
      } },
      { provide: MembershipService, useValue: membership },
      { provide: RolePolicyService, useValue: {} },
      { provide: ApprovalsService, useValue: {} }
    ]
  })(TestModule);
  const app = await NestFactory.create(TestModule, new FastifyAdapter(), { logger: false, abortOnError: false });
  t.after(() => app.close());
  await app.init();
  const artistId = "sk_live_should_never_appear";
  await assertZeroProviderCalls(async () => {
    for (const action of ["decide", "execute"]) {
      const response = await app.inject({
        method: "POST", url: "/approvals/foreign/" + action, headers: { "x-artist-id": artistId },
        payload: { decision: "approve", expectedRevision: 1, contentHash: "a".repeat(64), idempotencyKey: "foreign-request-key" }
      });
      assert.equal(response.statusCode, 403);
      assert.equal(response.json().message, "Not a member of this artist");
      assert.ok(!response.body.includes(artistId));
    }
  });
  assert.deepEqual(seen, Array(2).fill({ operatorId: "operator-a", artistId }));
});
