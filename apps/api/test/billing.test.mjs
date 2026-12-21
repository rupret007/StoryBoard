import "reflect-metadata";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import nock from "nock";
import { assertZeroProviderCalls } from "../../../scripts/test/helpers/nock-zero-call.mjs";

const require = createRequire(import.meta.url);
const { BillingService } = require("../dist/billing/billing.service.js");
const { BillingController } = require("../dist/billing/billing.controller.js");
const { StripeAdapter } = require("../dist/billing/adapters/stripe.adapter.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const keys = { STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_PRO_PRICE_ID: "price_pro", STRIPE_WEBHOOK_SECRET: "whsec_fake" };
const { StripeWebhookController } = require("../dist/integrations/stripe-webhook.controller.js");
const { StripeWebhookIdempotencyService } = require("../dist/integrations/stripe-webhook-idempotency.service.js");
const checkout = { mode: "subscription", payment_status: "paid", client_reference_id: "a", customer: "cus_a", subscription: "sub_a" };

function fixture(env = keys, route = "billing") {
  const rows = [
    { artistId: "a", plan: "free", billingStatus: "waitlist_beta" },
    { artistId: "b", plan: "pro", stripeCustomerId: "cus_b", stripeSubscriptionId: "sub_b", billingStatus: "active" }
  ];
  const artistPlan = {
    findUnique: async ({ where }) => rows.find(row => Object.entries(where).every(([key, value]) => row[key] === value)),
    async upsert({ where, create, update }) {
      const row = await this.findUnique({ where });
      if (row) Object.assign(row, update);
      else rows.push(create);
    },
    async update({ where, data }) { Object.assign(await this.findUnique({ where }), data); }
  };
  const prisma = { client: { artistPlan, artist: { findUniqueOrThrow: async () => ({ name: "Band A" }), findUnique: async ({ where }) => ["a", "b"].includes(where.id) ? { id: where.id, name: "Band A" } : null },
    artistMembership: { findUnique: async ({ where: { operatorId_artistId: { artistId, operatorId } } }) =>
      artistId === "a" ? { role: operatorId === "owner" ? "owner" : "member" } : null }
  } };
  const config = { get: key => env[key], getOrThrow: () => "https://band.example" };
  const stripe = new StripeAdapter(config);
  const state = { customer: "cus_a", metadata: { artistId: "a" }, status: "active",
    items: { data: [{ price: "price_pro", current_period_end: 2100000000 }] } };
  stripe.retrieveSubscription = async id => ({ ...state, id });
  const seen = new Set();
  prisma.client.stripeWebhookEvent = { findUnique: async ({ where }) => seen.has(where.eventId) ? { status: "completed" } : null };
  prisma.client.$queryRaw = async (_, artistId) => rows.filter(row => row.artistId === artistId)
    .map(row => ({ version: JSON.stringify(row) }));
  const receipts = new StripeWebhookIdempotencyService(prisma);
  receipts.runOnce = async (id, run) => {
    if (seen.has(id)) return { duplicate: true };
    await run(prisma.client);
    seen.add(id);
    return { duplicate: false };
  };
  const billing = new BillingService(prisma, stripe, config, receipts);
  billing.onModuleInit();
  const controller = new BillingController(new MembershipService(prisma), new RolePolicyService(prisma), billing, stripe, receipts);
  const webhook = route === "billing" ? controller : new StripeWebhookController(config, receipts, {
    process: (event, tx) => billing.handleWebhookEvent(event, tx)
  });
  function deliver(type, object, id = type) {
    const rawBody = JSON.stringify({ created: 1700000000, id: "evt_" + id.replaceAll(".", "_"), type, data: { object } });
    const time = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", keys.STRIPE_WEBHOOK_SECRET).update(`${time}.${rawBody}`).digest("hex");
    return webhook.webhook({ rawBody }, `t=${time},v1=${sig}`);
  }
  return { state, webhook, rows, billing, controller, stripe, deliver, artistPlan };
}

test("missing any key disables both sessions without outbound requests", () => assertZeroProviderCalls(async () => {
  for (const key of Object.keys(keys)) {
    const { billing } = fixture({ ...keys, [key]: " " });
    const status = await billing.getStatus("b");
    assert.equal(status.stripeConfigured, false);
    assert.equal(status.portalAvailable, false);
    assert.equal(status.statusMessage, "Billing checkout is ready as soon as Stripe keys are connected.");
    for (const call of ["createCheckoutSession", "createPortalSession"]) {
      await assert.rejects(billing[call]("b"), error => error.status === 503 && error.response.code === "stripe_not_configured");
    }
  }
  await assert.rejects(fixture({}).controller.webhook({}), { status: 503 });
}));

test("legacy missing table preserves the beta grant", async () => {
  const { artistPlan, billing } = fixture({});
  artistPlan.findUnique = async () => { throw Object.assign(new Error(), { code: "P2021" }); };
  assert.equal((await billing.getStatus("a")).tier, "PRO");
});

test("webhooks require the exact signed body and deduplicate a completed Checkout", async () => {
  const { controller, deliver, rows } = fixture();
  for (const signature of [undefined, "t=1,v1=bad"]) {
    await assert.rejects(controller.webhook({ rawBody: "{}" }, signature), { status: 400 });
  }
  const type = "checkout.session.completed";
  assert.deepEqual(await deliver(type, checkout), { ok: true, duplicate: false });
  assert.deepEqual(rows[0], { artistId: "a", plan: "pro", billingStatus: "active", stripeCustomerId: "cus_a",
    stripeSubscriptionId: "sub_a", stripePriceId: "price_pro", cancelAtPeriodEnd: false, currentPeriodEnd: new Date(2100000000000) });
  await deliver("customer.subscription.deleted", { id: "sub_a", customer: "cus_a" });
  assert.deepEqual(await deliver(type, checkout), { ok: true, duplicate: true });
  assert.equal(rows[0].plan, "free");
  assert.equal(rows[0].billingStatus, "canceled");
  assert.equal(rows[0].stripeCustomerId, "cus_a");
  // The ended subscription id stays as a tombstone so late events cannot revive it.
  assert.equal(rows[0].stripeSubscriptionId, "sub_a");
  assert.equal(rows[0].cancelAtPeriodEnd, false);
  assert.equal((await deliver("unknown", {})).ok, true);
});

test("subscription and invoice changes resolve by metadata, customer or subscription", async () => {
  const { rows, deliver, billing, state } = fixture();
  const obj = { id: "sub_a", customer: "cus_a" };
  state.status = "trialing";
  await deliver("customer.subscription.created", { ...obj, metadata: { artistId: "a" }, status: "trialing" });
  assert.equal(rows[0].billingStatus, "active");
  state.status = "past_due";
  await deliver("invoice.payment_failed", { customer: "cus_a", subscription: "sub_a" });
  assert.equal(rows[0].billingStatus, "past_due");
  for (const status of ["active", "past_due", "unpaid", "incomplete_expired", "canceled"]) {
    Object.assign(state, { status, cancel_at_period_end: true });
    state.items.data[0].current_period_end = 1900000000;
    await deliver("customer.subscription.updated", { id: "sub_a", status, cancel_at_period_end: true,
      items: { data: [{ current_period_end: 1900000000, price: { id: "price_pro" } }] } }, status);
    const view = await billing.getStatus("a");
    const pro = ["active", "past_due"].includes(status);
    assert.equal(view.tier, pro ? "PRO" : "FREE");
    assert.equal(view.billingStatus, pro ? status : "canceled");
    assert.equal(view.currentPeriodEnd, new Date(1900000000000).toISOString());
    assert.equal(view.cancelAtPeriodEnd, pro);
  }
});

test("owner sessions use only the selected band's customer and configured web origin", async () => {
  const { controller, rows, stripe, deliver } = fixture();
  const owner = { id: "owner" };
  const b = { ...rows[1] };
  const req = { body: { customerId: "cus_b" }, headers: { origin: "https://other.example" } };
  stripe.createBillingPortalSession = input => input;
  stripe.createCheckoutSession = input => input;
  for (const route of ["portal", "checkout"]) {
    await assert.rejects(controller[route](owner, req, "b"), { status: 403 });
    await assert.rejects(controller[route]({ id: "member" }, req, "a"), { status: 403 });
  }
  await assert.rejects(controller.portal(owner, req, "a"), error => error.status === 400 && error.response.code === "no_billing_customer");
  assert.deepEqual(await controller.checkout(owner, req, "a"), {
    artistId: "a", artistName: "Band A", customerId: null,
    successUrl: "https://band.example/settings?billing=success", cancelUrl: "https://band.example/settings?billing=canceled",
    idempotencyKey: "bandduder-pro-checkout:a:new:none:waitlist_beta"
  });
  await deliver("checkout.session.completed", checkout);
  assert.deepEqual(await controller.portal(owner, req, "a"), { customerId: "cus_a", returnUrl: "https://band.example/settings" });
  await deliver("customer.subscription.deleted", { metadata: { artistId: "a" }, customer: "cus_b", id: "sub_b" });
  await deliver("invoice.payment_failed", { customer: "cus_b", subscription: "sub_a" });
  assert.deepEqual(rows[1], b);
  assert.equal(rows[0].billingStatus, "active");
});

test("the SDK sends one monthly Pro item and both artist references, and rejects the wrong price", async () => {
  const { billing } = fixture();
  const price = { id: "price_pro", active: true, unit_amount: 1000, currency: "usd",
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } };
  nock.disableNetConnect();
  try {
    const mock = nock("https://api.stripe.com")
      .get("/v1/prices/price_pro").reply(200, { ...price, unit_amount: 1500 })
      .get("/v1/prices/price_pro").reply(200, price)
      .post("/v1/checkout/sessions", body => body.mode === "subscription" &&
        body.client_reference_id === "a" && body["metadata[artistId]"] === "a" &&
        body["subscription_data[metadata][artistId]"] === "a" &&
        body["line_items[0][price]"] === "price_pro" && body["line_items[0][quantity]"] === "1")
      .reply(200, { url: "https://checkout.example/session" })
      .post("/v1/billing_portal/sessions", body => body.customer === "cus_b" && body.return_url === "https://band.example/settings")
      .reply(200, { url: "https://portal.example/session" });
    await assert.rejects(billing.createCheckoutSession("a"), { status: 503 });
    assert.deepEqual(await billing.createCheckoutSession("a"), { url: "https://checkout.example/session" });
    assert.deepEqual(await billing.createPortalSession("b"), { url: "https://portal.example/session" });
    mock.done();
  } finally {
    nock.cleanAll();
    nock.enableNetConnect();
  }
});

test("a returning customer can replace a canceled subscription without a late deletion canceling the new one", async () => {
  const { deliver, rows, billing, stripe, state } = fixture();
  await deliver("checkout.session.completed", checkout, "first");
  state.status = "canceled";
  await deliver("customer.subscription.updated", { id: "sub_a", customer: "cus_a", status: "canceled" });
  state.status = "active";
  stripe.createCheckoutSession = input => input;
  assert.equal((await billing.createCheckoutSession("a")).customerId, "cus_a");
  await deliver("checkout.session.completed", { ...checkout, subscription: "sub_new" }, "second");
  await deliver("customer.subscription.deleted", { id: "sub_a", customer: "cus_a" });
  assert.equal(rows[0].stripeSubscriptionId, "sub_new");
  assert.equal(rows[0].plan, "pro");
});

test("only the signed webhook bypasses production origin checks and captures raw JSON", async () => {
  const { CsrfOriginGuard } = require("../dist/auth/csrf-origin.guard.js");
  const { attachStripeWebhookRawBody, readStripeRawBody } = require("../dist/integrations/stripe-webhook-raw-body.js");
  const guard = new CsrfOriginGuard({ get: () => "production", getOrThrow: () => "https://band.example" });
  const server = require("fastify")();
  attachStripeWebhookRawBody(server);
  for (const url of ["/billing/webhook", "/integrations/stripe/webhook", "/billing/checkout", "/billing/portal"]) {
    server.post(url, async req => {
      const context = { switchToHttp: () => ({ getRequest: () => req }) };
      if (url.endsWith("/webhook")) assert.equal(guard.canActivate(context), true);
      else assert.throws(() => guard.canActivate(context), { status: 403 });
      return { raw: readStripeRawBody(req) };
    });
  }
  try {
    const payload = '{  "id": "evt_example" }';
    for (const url of ["/billing/webhook", "/integrations/stripe/webhook", "/billing/checkout", "/billing/portal"]) {
      const response = await server.inject({ method: "POST", url, payload, headers: { "content-type": "application/json" } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().raw, url.endsWith("/webhook") ? payload : null);
    }
  } finally {
    await server.close();
  }
});


test("late or out of order events never re-grant Pro after a subscription ends", async () => {
  const { deliver, rows } = fixture();
  await deliver("checkout.session.completed", { ...checkout, payment_status: "paid" }, "c1");
  assert.equal(rows[0].plan, "pro");
  await deliver("customer.subscription.deleted", { id: "sub_a", customer: "cus_a" }, "d1");
  assert.equal(rows[0].plan, "free");
  await deliver("customer.subscription.updated", { id: "sub_a", customer: "cus_a", status: "active" }, "late_updated");
  assert.equal(rows[0].plan, "free");
  assert.equal(rows[0].billingStatus, "canceled");
  await deliver("checkout.session.completed", { ...checkout, payment_status: "paid" }, "late_checkout");
  assert.equal(rows[0].plan, "free");
  await deliver("customer.subscription.created", { id: "sub_a", customer: "cus_a", metadata: { artistId: "a" }, status: "active" }, "late_created");
  assert.equal(rows[0].plan, "free");
  await deliver("invoice.payment_failed", { customer: "cus_a", subscription: "sub_a" }, "late_failed");
  assert.equal(rows[0].billingStatus, "canceled");
  // A genuinely new subscription can still replace the ended one.
  await deliver("checkout.session.completed", { ...checkout, subscription: "sub_again", payment_status: "paid" }, "c2");
  assert.equal(rows[0].plan, "pro");
  assert.equal(rows[0].stripeSubscriptionId, "sub_again");
});

test("an unpaid Checkout session does not grant Pro until the delayed payment succeeds", async () => {
  const { deliver, rows } = fixture();
  await deliver("checkout.session.completed", { ...checkout, payment_status: "unpaid" }, "u1");
  assert.notEqual(rows[0].plan, "pro");
  await deliver("checkout.session.async_payment_succeeded", { ...checkout, payment_status: "paid" }, "u2");
  assert.equal(rows[0].plan, "pro");
  assert.equal(rows[0].billingStatus, "active");
});

test("beta grant bands cannot start Checkout and status reports checkout unavailable", async () => {
  const { billing, rows, stripe } = fixture();
  rows.push({ artistId: "p", plan: "pilot", billingStatus: "waitlist_beta" });
  let calls = 0;
  stripe.createCheckoutSession = () => { calls += 1; return { url: "https://checkout.example" }; };
  await assert.rejects(billing.createCheckoutSession("p"), error => error.status === 409 && error.response.code === "beta_grant_active");
  assert.equal(calls, 0);
  assert.equal((await billing.getStatus("p")).checkoutAvailable, false);
  assert.equal((await billing.getStatus("a")).checkoutAvailable, true);
});

test("webhook events for a band that no longer exists are acknowledged without writing", async () => {
  const { deliver, rows } = fixture();
  const before = rows.length;
  assert.deepEqual(await deliver("checkout.session.completed", { client_reference_id: "gone", customer: "cus_g", subscription: "sub_g" }, "g1"),
    { ok: true, duplicate: false });
  assert.equal(rows.length, before);
});

test("Checkout uses a stable Stripe idempotency key for the band's current billing state", async () => {
  const { billing, stripe } = fixture();
  const keysSeen = [];
  stripe.createCheckoutSession = input => { keysSeen.push(input.idempotencyKey); return input; };
  await billing.createCheckoutSession("a");
  await billing.createCheckoutSession("a");
  assert.equal(keysSeen.length, 2);
  assert.equal(keysSeen[0], keysSeen[1]);
  assert.match(keysSeen[0], /^bandduder-pro-checkout:a:/);
});

for (const route of ["billing", "integrations"]) {
  test(route + " reconciles signed Checkout, outage, replacement and stale invoices", async () => {
    const { state, webhook, controller, stripe, deliver, rows } = fixture(keys, route);
    const before = structuredClone(rows);
    const type = "checkout.session.completed";
    await assert.rejects(webhook.webhook({ rawBody: "{}" }, "t=1,v1=bad"), { status: 400 });
    const time = Math.floor(Date.now() / 1000);
    const signed = JSON.stringify({ id: "evt_raw", type, data: { object: checkout } });
    const mac = createHmac("sha256", keys.STRIPE_WEBHOOK_SECRET).update(time + "." + signed).digest("hex");
    await assert.rejects(webhook.webhook({ rawBody: signed + " " }, "t=" + time + ",v1=" + mac), { status: 400 });
    const disabled = fixture({ STRIPE_WEBHOOK_SECRET: keys.STRIPE_WEBHOOK_SECRET }, route);
    disabled.stripe.retrieveSubscription = async () => assert.fail("disabled provider lookup");
    await assert.rejects(disabled.deliver(type, checkout), { status: 503 });
    assert.deepEqual(disabled.rows, before);
    stripe.createCheckoutSession = input => input;
    const owner = { id: "owner" };
    await controller.checkout(owner, {}, "a");
    assert.equal((await controller.status(owner, { query: { billing: "success" } }, "a")).tier, "FREE");
    await deliver(type, { ...checkout, customer: "cus_b" }, "foreign");
    await deliver(type, { ...checkout, line_items: { data: [{ price: "price_other" }] } }, "wrong_line");
    await deliver(type, { ...checkout, metadata: { artistId: "b" } }, "conflict");
    state.customer = "cus_b";
    await deliver(type, checkout, "provider_customer");
    state.customer = "cus_a";
    const items = state.items;
    state.items = { data: [] };
    await deliver(type, checkout, "empty");
    state.items = { data: [{ price: "price_other", current_period_end: 2100000000 }] };
    await deliver(type, checkout, "wrong");
    state.items = items;
    const retrieve = stripe.retrieveSubscription;
    stripe.retrieveSubscription = async () => { throw new Error("offline"); };
    await assert.rejects(deliver(type, checkout, "retry"), { status: 503 });
    assert.deepEqual(rows, before);
    stripe.retrieveSubscription = retrieve;
    assert.equal((await deliver(type, checkout, "retry")).duplicate, false);
    stripe.retrieveSubscription = async () => { throw new Error("duplicate called provider"); };
    assert.equal((await deliver(type, checkout, "retry")).duplicate, true);
    stripe.retrieveSubscription = retrieve;
    assert.equal(rows[0].plan, "pro");
    await deliver("customer.subscription.deleted", { customer: "cus_a", id: "sub_a" });
    await deliver("customer.subscription.updated", { customer: "cus_a", id: "sub_a", status: "active" });
    assert.equal(rows[0].plan, "free");
    await deliver(type, { ...checkout, subscription: "sub_new" }, "replace");
    state.status = "past_due";
    for (const [i, invoice] of [{}, { subscription: "sub_a" },
      { subscription: "sub_new", parent: { subscription_details: { subscription: "sub_a" } } }].entries()) {
      await deliver("invoice.payment_failed", { customer: "cus_a", ...invoice }, "late" + i);
    }
    assert.equal(rows[0].stripeSubscriptionId, "sub_new");
    assert.equal(rows[0].billingStatus, "active");
    assert.deepEqual(rows[1], before[1]);
  });
}

test("the subscription adapter checks the monthly price contract and single licensed quantity", async () => {
  const stripe = new StripeAdapter({ get: key => keys[key] });
  const price = { id: "price_pro", currency: "usd", unit_amount: 1000,
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } };
  const item = { quantity: 1, price, current_period_end: 2100000000 };
  const variants = [[item], [{ ...item, price: { ...price, unit_amount: 1500 } }],
    [{ ...item, quantity: 2 }], [item, item], []];
  nock.disableNetConnect();
  try {
    for (const [i, data] of variants.entries()) {
      const mock = nock("https://api.stripe.com").get("/v1/subscriptions/sub_a")
        .reply(200, { id: "sub_a", customer: "cus_a", status: "active", items: { data } });
      const result = await stripe.retrieveSubscription("sub_a");
      assert.equal(result.items.data.length, i === 0 ? 1 : 0);
      mock.done();
    }
  } finally {
    nock.cleanAll();
    nock.enableNetConnect();
  }
});

test("a failed renewal and an outage cannot extend or shorten confirmed access", async t => {
  const { deliver, billing, state, stripe, rows } = fixture();
  await deliver("checkout.session.completed", checkout);
  state.status = "past_due";
  state.items.data[0].current_period_end += 86400;
  await deliver("invoice.payment_failed", { customer: "cus_a", parent: { subscription_details: { subscription: "sub_a" } } });
  assert.equal(rows[0].currentPeriodEnd.getTime(), 2100000000000);
  stripe.retrieveSubscription = async () => { throw new Error("offline"); };
  await assert.rejects(deliver("customer.subscription.updated", { id: "sub_a", customer: "cus_a" }), { status: 503 });
  assert.equal((await billing.getStatus("a")).tier, "PRO");
  t.mock.method(Date, "now", () => 2100000000000);
  assert.equal((await billing.getStatus("a")).tier, "FREE");
});

for (const route of ["billing", "integrations"]) {
  test(route + " verifies the prior subscription before replacing it ahead of deletion", async () => {
    const { deliver, stripe, rows, state } = fixture(keys, route);
    await deliver("checkout.session.completed", checkout, "initial");
    const replacement = { ...checkout, subscription: "sub_next" };
    await deliver("checkout.session.completed", replacement, "competing");
    assert.equal(rows[0].stripeSubscriptionId, "sub_a");
    stripe.retrieveSubscription = async id => ({ ...state, id, status: id === "sub_a" ? "canceled" : "active" });
    await deliver("customer.subscription.created", { id: "sub_next", customer: "cus_a", metadata: { artistId: "a" } });
    await deliver("customer.subscription.deleted", { id: "sub_a", customer: "cus_a" });
    assert.equal(rows[0].stripeSubscriptionId, "sub_next");
    assert.equal(rows[0].plan, "pro");
  });
}

test("archived renewal requires an existing price binding and the configured product", async () => {
  const stripe = new StripeAdapter({ get: key => keys[key] });
  const price = { id: "price_old", active: false, product: "prod_pro", unit_amount: 1000, currency: "usd",
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } };
  nock.disableNetConnect();
  try {
    for (const [bound, product, accepted] of [[undefined, "prod_pro", false], ["price_other", "prod_pro", false],
      ["price_old", "prod_other", false], ["price_old", "prod_pro", true]]) {
      const mock = nock("https://api.stripe.com").get("/v1/subscriptions/sub_a")
        .reply(200, { id: "sub_a", customer: "cus_a", status: "active", items: {
          data: [{ price, quantity: 1, current_period_end: 2100000000 }] } });
      if (bound === "price_old") mock.get("/v1/prices/price_pro").reply(200, { id: "price_pro", product });
      const result = await stripe.retrieveSubscription("sub_a", bound);
      assert.equal(result.items.data[0]?.price, accepted ? "price_old" : undefined);
      mock.done();
    }
  } finally { nock.cleanAll(); nock.enableNetConnect(); }
});

for (const route of ["billing", "integrations"]) {
  test(route + " preserves a verified old price on renewal, never on a new subscription", async () => {
    const { deliver, rows, state } = fixture(keys, route);
    const update = { id: "sub_a", metadata: { artistId: "a" }, customer: "cus_a", items: { data: [{ price: "price_old" }] } };
    state.items.data[0].price = "price_old";
    await deliver("customer.subscription.created", update, "foreign_price");
    assert.equal(rows[0].plan, "free");
    Object.assign(rows[0], { plan: "pro", billingStatus: "active", stripeSubscriptionId: "sub_a",
      stripeCustomerId: "cus_a", stripePriceId: "price_old", currentPeriodEnd: new Date(1) });
    await deliver("customer.subscription.updated", update, "renew");
    assert.equal(rows[0].currentPeriodEnd.getTime(), 2100000000000);
    assert.equal(rows[0].stripePriceId, "price_old");
    await deliver("customer.subscription.deleted", update, "ended");
    assert.equal(rows[0].plan, "free");
  });
}
