import "reflect-metadata";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const require = createRequire(import.meta.url);
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { BillingService } = require("../../dist/billing/billing.service.js");
const { BillingController } = require("../../dist/billing/billing.controller.js");
const { StripeAdapter } = require("../../dist/billing/adapters/stripe.adapter.js");
const { StripeWebhookController } = require("../../dist/integrations/stripe-webhook.controller.js");
const { StripeWebhookIdempotencyService } = require("../../dist/integrations/stripe-webhook-idempotency.service.js");
const { SocialWeeklyPlanService } = require("../../dist/manager/social-weekly-plan.service.js");
const { UsageController } = require("../../dist/usage.controller.js");

for (const route of ["billing", "integrations"]) {
  test(route + " rolls back plan and receipt, fences equal-second deliveries and expires queued access", async t => {
    const client = createPrismaClient();
    const prisma = { client };
    const artistId = randomUUID().replaceAll("-", "");
    const prefix = "evt_" + artistId;
    const where = { artistId };
    const customer = "cus_" + artistId;
    const id = "sub_" + artistId;
    const env = { STRIPE_SECRET_KEY: "synthetic", STRIPE_WEBHOOK_SECRET: "fixture", STRIPE_PRO_PRICE_ID: "price_fixture" };
    const config = { get: key => env[key] };
    const receipts = new StripeWebhookIdempotencyService(prisma);
    const stripe = new StripeAdapter(config);
    const billing = new BillingService(prisma, stripe, config, receipts);
    billing.onModuleInit();
    const grants = t.mock.method(billing.log, "log", () => {});
    const controller = route === "billing" ? new BillingController(null, null, billing, stripe, receipts)
      : new StripeWebhookController(config, receipts, { process: (event, tx) => billing.handleWebhookEvent(event, tx) });
    const end = Math.floor(Date.now() / 1000) + 3600;
    const state = { id, customer, metadata: { artistId }, status: "active", cancel_at_period_end: true,
      items: { data: [{ price: "price_fixture", current_period_end: end }] } };
    stripe.retrieveSubscription = async () => state;
    function deliver(suffix, status) {
      const rawBody = JSON.stringify({ id: prefix + suffix, created: 1700000000, type: "customer.subscription.updated",
        data: { object: { id, customer, metadata: { artistId }, status } } });
      const time = Math.floor(Date.now() / 1000);
      const sig = createHmac("sha256", env.STRIPE_WEBHOOK_SECRET).update(time + "." + rawBody).digest("hex");
      return controller.webhook({ rawBody }, "t=" + time + ",v1=" + sig);
    }
    t.after(async () => {
      await client.stripeWebhookEvent.deleteMany({ where: { eventId: { startsWith: prefix } } });
      await client.auditEvent.deleteMany({ where: { artistId } });
      await client.artist.deleteMany({ where: { id: artistId } });
      await client.$disconnect();
    });
    await client.artist.create({ data: { id: artistId, name: "Fixture", slug: artistId, plan: { create: { plan: "free" } } } });
    const read = () => client.artistPlan.findUniqueOrThrow({ where });
    const apply = billing.handleWebhookEvent.bind(billing);
    billing.handleWebhookEvent = async (event, tx) => {
      await apply(event, tx);
      assert.equal((await tx.artistPlan.findUniqueOrThrow({ where })).plan, "pro");
      throw new Error("forced rollback");
    };
    await assert.rejects(deliver("grant", "active"), /forced rollback/);
    assert.equal((await read()).plan, "free");
    assert.equal(grants.mock.callCount(), 0);
    assert.equal(await client.stripeWebhookEvent.count({ where: { eventId: prefix + "grant" } }), 0);
    billing.handleWebhookEvent = apply;
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    stripe.retrieveSubscription = async () => {
      started.resolve();
      await release.promise;
      return { ...state, status: "canceled" };
    };
    const slow = deliver("slow", "canceled");
    await Promise.race([started.promise, slow.then(() => assert.fail("missing lookup"))]);
    stripe.retrieveSubscription = async () => state;
    try {
      assert.equal((await deliver("grant", "active")).duplicate, false);
    } finally {
      release.resolve();
    }
    await assert.rejects(slow, { status: 503 });
    assert.equal((await deliver("slow", "canceled")).duplicate, false);
    assert.equal((await deliver("grant", "active")).duplicate, true);
    assert.equal((await read()).billingStatus, "active");
    assert.deepEqual(grants.mock.calls.map(call => call.arguments), [["billing.pro_granted"]]);
    assert.equal(await client.stripeWebhookEvent.count({
      where: { eventId: { startsWith: prefix }, status: "completed", appliedAt: { not: null } }
    }), 2);
    assert.equal((await billing.getStatus(artistId)).tier, "PRO");
    const weekly = new SocialWeeklyPlanService(prisma, null);
    const queued = () => weekly.draftPlan(artistId, {}, { operatorId: "fixture", label: "Fixture" });
    const usage = new UsageController(prisma, { resolveArtistId: async () => artistId }, { assertOwner: async () => {} });
    await usage.export({}, { id: "fixture" }, {});
    t.mock.method(Date, "now", () => end * 1000);
    assert.equal((await billing.getStatus(artistId)).tier, "FREE");
    await assert.rejects(usage.export({}, { id: "fixture" }, {}), { status: 402 });
    await assert.rejects(queued(), { status: 402 });
  });
}
