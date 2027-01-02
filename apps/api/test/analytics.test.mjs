import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { bandProgressFixture } from "./helpers/band-progress.mjs";

const require = createRequire(import.meta.url);
const { AnalyticsService } = require("../dist/observability/analytics.service.js");
const { AuthController } = require("../dist/auth/auth.controller.js");
const { OnboardingController } = require("../dist/memberships/onboarding.controller.js");
const { MembershipsController } = require("../dist/memberships/memberships.controller.js");
const { ApprovalsController } = require("../dist/approvals/approvals.controller.js");
const { BookingHoldsController } = require("../dist/booking/booking-holds.controller.js");
const { BookingOpportunitiesService } = require("../dist/booking/booking-opportunities.service.js");
const { BookingOpportunitiesController } = require("../dist/booking/booking-opportunities.controller.js");
const { BookingRepliesController } = require("../dist/booking/booking-replies.controller.js");
const { SettlementsController } = require("../dist/operations/operations.controller.js");
const { ShowMoneyController } = require("../dist/operations/show-money.controller.js");
const { DealFlowController } = require("../dist/booking/deal-flow.controller.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");

const { ManagerController } = require("../dist/manager/manager.controller.js");
const { SocialController } = require("../dist/social/social.controller.js");
const { SocialWeeklyPlanController } = require("../dist/manager/social-weekly-plan.controller.js");
const { BookingCampaignsController } = require("../dist/booking/booking-campaigns.controller.js");
const { ShortNoticeController } = require("../dist/booking/short-notice.controller.js");

const USER = "cm4qz8k2b0000abcd1234user";
const DEMO = "cm4qz8k2b0000abcd1234demo";
const REAL = "cm4qz8k2b0000abcd1234real";
const ROW = "cm4qz8k2b0000abcd12340row";
const settle = () => new Promise((resolve) => setImmediate(resolve));
const config = (values) => ({ get: (key) => values[key], getOrThrow: (key) => values[key] });

function prismaStub(lookups = []) {
  return {
    client: {
      artist: {
        findUnique: async ({ where }) => {
          lookups.push(where.id);
          return { slug: where.id === DEMO ? "demo-band" : "real-band" };
        }
      }
    }
  };
}

function mockClient() {
  const sent = [];
  const calls = { shutdown: 0, options: [] };
  const factory = (key, options) => {
    calls.options.push({ key, options });
    return {
      capture: (message) => sent.push(message),
      shutdown: async () => { calls.shutdown += 1; }
    };
  };
  return { sent, calls, factory };
}

test("without a key there is no client, no lookup and no network", async () => {
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (...args) => { fetched.push(args); throw new Error("no network"); };
  try {
    for (const values of [{}, { POSTHOG_KEY: "   ", POSTHOG_HOST: "https://eu.i.posthog.com" }]) {
      const lookups = [];
      let constructed = 0;
      const analytics = new AnalyticsService(config(values), prismaStub(lookups), () => { constructed += 1; });
      analytics.captureFor({ id: USER }, REAL, "today_opened", {});
      await settle();
      await analytics.onApplicationShutdown();
      assert.equal(constructed, 0);
      assert.deepEqual(lookups, []);
    }
    // The real factory is never reached either: posthog-node stays unloaded.
    new AnalyticsService(config({}), prismaStub()).captureFor({ id: USER }, REAL, "today_opened", {});
    assert.equal(Object.keys(require.cache).some((path) => path.includes("/posthog-node/")), false);
    assert.deepEqual(fetched, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("demo tagging: the demo workspace and Dev login are demo, a normal user is not", async () => {
  const { sent, calls, factory } = mockClient();
  const lookups = [];
  const analytics = new AnalyticsService(config({ POSTHOG_KEY: " phc_placeholder " }), prismaStub(lookups), factory);
  analytics.captureFor({ id: USER }, DEMO, "band_created", { first: true });
  await settle();
  analytics.captureFor({ id: USER, devBypass: true }, REAL, "band_created", { first: false });
  await settle();
  analytics.captureFor({ id: USER }, REAL, "band_created", { first: false });
  await settle();
  analytics.captureFor({ id: USER }, REAL, "band_created", { first: false });
  await settle();
  analytics.captureFor({ id: USER, devBypass: true }, null, "sign_in_succeeded", { method: "dev" });
  analytics.captureFor({ id: USER }, null, "sign_in_succeeded", { method: "google" });
  await settle();
  assert.deepEqual(sent.map((message) => [message.event, message.properties.is_demo]), [
    ["band_created", true], ["band_created", true], ["band_created", false], ["band_created", false],
    ["sign_in_succeeded", true], ["sign_in_succeeded", false]
  ]);
  assert.deepEqual(sent[0], { distinctId: USER, event: "band_created", properties: { first: true, band_id: DEMO, is_demo: true } });
  assert.deepEqual(sent.at(-1).properties, { method: "google", is_demo: false }, "no band_id on an event that has none");
  assert.deepEqual(lookups, [DEMO, REAL], "each workspace is looked up once, and Dev login needs no lookup");
  assert.deepEqual(calls.options, [{
    key: "phc_placeholder",
    options: { host: "https://us.i.posthog.com", flushAt: 20, flushInterval: 10000, requestTimeout: 5000, disableGeoip: true }
  }]);
});

test("payloads are reduced to the allow-list", async () => {
  const { sent, factory } = mockClient();
  const analytics = new AnalyticsService(config({ POSTHOG_KEY: "phc_placeholder", POSTHOG_HOST: "https://eu.i.posthog.com" }), prismaStub(), factory);
  analytics.captureFor({ id: USER, email: "booker@venue.example", name: "Travis" }, REAL, "booking_confirmed", {
    opportunity_id: ROW, source: "booked", venue: "Example Hall", fee_minor: 40000, email: "booker@venue.example"
  });
  await settle();
  assert.deepEqual(sent, [{ distinctId: USER, event: "booking_confirmed", properties: { opportunity_id: ROW, source: "booked", band_id: REAL, is_demo: false } }]);
});

test("capture errors are swallowed and shutdown flushes once", async () => {
  let shutdowns = 0;
  const analytics = new AnalyticsService(config({ POSTHOG_KEY: "phc_placeholder" }), prismaStub(), () => ({
    capture: () => { throw new Error("posthog down"); },
    shutdown: async () => { shutdowns += 1; throw new Error("still down"); }
  }));
  assert.equal(analytics.captureFor({ id: USER }, REAL, "today_opened", {}), undefined);
  await settle();
  await assert.doesNotReject(analytics.onApplicationShutdown());
  assert.equal(shutdowns, 1);

  const broken = new AnalyticsService(config({ POSTHOG_KEY: "phc_placeholder" }), { client: { artist: { findUnique: async () => { throw new Error("db down"); } } } }, mockClient().factory);
  assert.doesNotThrow(() => broken.captureFor({ id: USER }, REAL, "today_opened", {}));
  await assert.doesNotReject(broken.onApplicationShutdown());
  assert.doesNotThrow(() => new AnalyticsService(config({ POSTHOG_KEY: "phc_placeholder" }), prismaStub(), () => { throw new Error("bad host"); })
    .captureFor({ id: USER }, REAL, "today_opened", {}));
});

test("shutdown waits for an event still looking up its workspace before flushing", async () => {
  const order = [];
  let release;
  const lookup = new Promise((resolve) => { release = resolve; });
  const analytics = new AnalyticsService(config({ POSTHOG_KEY: "phc_placeholder" }), { client: { artist: { findUnique: () => lookup } } }, () => ({
    capture: () => order.push("capture"),
    shutdown: async () => order.push("shutdown")
  }));
  analytics.captureFor({ id: USER }, REAL, "today_opened", {});
  const stopping = analytics.onApplicationShutdown();
  release({ slug: "real-band" });
  await stopping;
  assert.deepEqual(order, ["capture", "shutdown"]);
});

test("the real client delivers to the configured host on shutdown, with no person data", async (t) => {
  const bodies = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      bodies.push((body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : body).toString("utf8"));
      response.end("{}");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const host = `http://127.0.0.1:${server.address().port}`;
  const analytics = new AnalyticsService(config({ POSTHOG_KEY: "phc_placeholder", POSTHOG_HOST: host }), prismaStub());
  analytics.captureFor({ id: USER, email: "booker@venue.example", name: "Travis" }, DEMO, "band_created", { first: true });
  await analytics.onApplicationShutdown();
  const sent = bodies.filter(Boolean).flatMap((body) => JSON.parse(body).batch ?? []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].event, "band_created");
  assert.equal(sent[0].distinct_id, USER);
  assert.deepEqual(
    Object.keys(sent[0].properties).filter((key) => !key.startsWith("$")).sort(),
    ["band_id", "first", "is_demo"]
  );
  for (const secret of ["venue.example", "Travis"]) assert.equal(bodies.join("").includes(secret), false, secret);
});

/** Controllers with stub services, recording what each handler asks analytics to send. */
function recorder() {
  const events = [];
  return { events, analytics: { captureFor: (actor, artistId, name, props) => events.push([name, artistId, props]) } };
}
const operator = { id: USER, email: "booker@venue.example", name: "Travis" };
const req = { storyboardSession: null };
const membership = { resolveArtistId: async () => REAL };
const roles = { assertCanMutateWorkflow: async () => {}, assertOwner: async () => {}, assertMinRole: async () => {}, getRole: async () => "owner" };

test("band progress records each successful step once across members, with no names, contacts or copy", async () => {
  const { sent, newAnalytics } = bandProgressFixture();
  const saved = async (artistId, input) => ({ artistId, ...input, caption: "Come see the Midnight Pines!" });
  const expected = [];
  for (const actor of [operator, { id: ROW, name: "Sam", email: "sam@example.org" }]) {
    // A fresh API instance must see the same band's previous milestones.
    const analytics = newAnalytics();
    const manager = new ManagerController({ completeIntake: saved }, membership, roles, analytics);
    const social = new SocialController({ createDrop: saved }, {}, membership, roles, {}, analytics);
    const plans = new SocialWeeklyPlanController(membership, roles, {
      draftPlan: async (artistId, input) => ({ ...await saved(artistId, input), plans: [{ items: [{ caption: "Doors at seven" }] }] })
    }, analytics);
    const booking = new BookingCampaignsController({ create: saved }, {}, membership, roles, analytics);
    const steps = [
      ["setup_completed", () => manager.intake({
        profile: { bandMode: "original", businessName: "Midnight Pines" },
        members: [{ name: "Jo", email: "jo@example.org", phone: "555-0100" }]
      }, actor, req, REAL)],
      ["first_social_draft", () => social.createDrop({ note: "Doors at seven" }, actor, req, REAL)],
      ["first_campaign_plan", () => plans.draft({}, actor, req, REAL)],
      ["first_booking_draft", () => booking.create({
        name: "Summer tour", subjectTemplate: "Open dates", bodyTemplate: "Call Jo at 555-0100"
      }, actor, req, REAL)]
    ];
    for (const [event, run] of steps) {
      await run();
      await settle();
      if (actor === operator) expected.push({ distinctId: USER, event, properties: { band_id: REAL, is_demo: false } });
      assert.deepEqual(sent, expected, event);
    }
    await analytics.onApplicationShutdown();
  }
});

test("band progress counts saved show campaigns and short-notice drafts, never previews or failed saves", async () => {
  const { events, analytics } = recorder();
  const plans = new SocialWeeklyPlanController(membership, roles, {
    campaign: async (_, input) => {
      if (input.action === "preview") return { previews: [] };
      if (!input.binding) throw new Error("stale");
      return { preview: { caption: input.caption, currentRevision: true } };
    }
  }, analytics);
  const show = { eventId: ROW, goal: "attendance" };
  await plans.campaign({ ...show, action: "preview" }, operator, req, REAL);
  const save = { ...show, action: "save", caption: "Thursday at seven", accountId: ROW };
  await assert.rejects(plans.campaign(save, operator, req, REAL), /stale/);
  assert.deepEqual(events, []);
  await plans.campaign({ ...save, binding: "a".repeat(64) }, operator, req, REAL);
  const notice = new ShortNoticeController({ create: async () => ({ campaign: { id: ROW } }) }, membership, roles, analytics);
  await notice.create({ city: "Austin", weeks: 1, prospectIds: [ROW] }, operator, req, REAL);
  assert.deepEqual(events, [
    ["first_social_draft", REAL, {}],
    ["first_campaign_plan", REAL, {}],
    ["first_booking_draft", REAL, {}]
  ]);
});

test("sign-in, band created and band joined are recorded after the action succeeds", async () => {
  const { events, analytics } = recorder();
  const reply = { code: () => ({ redirect: () => null }) };
  let fail = false;
  const auth = new AuthController({
    devBypassLogin: async () => { if (fail) throw new Error("off"); return { ...operator, devBypass: true }; }
  }, config({ WEB_URL: "http://localhost:3000" }), membership, roles, analytics);
  await auth.devLogin(reply);
  fail = true;
  await auth.devLogin(reply);
  assert.deepEqual(events.splice(0), [["sign_in_succeeded", null, { method: "dev" }]]);

  const onboarding = new OnboardingController(
    { createFirstArtist: async () => ({ artistId: REAL, slug: "real-band" }), createAdditionalArtist: async () => ({ artistId: DEMO, slug: "x" }) },
    { mode: () => "invite_only", mayCreateFirstWorkspace: async () => true }, {}, { resolveArtistId: async () => REAL }, analytics
  );
  assert.deepEqual(await onboarding.createArtist({ name: "Example Band" }, operator, {}), { artistId: REAL, slug: "real-band" });
  await onboarding.createAdditionalArtist({ name: "Second Band", sourceArtistId: REAL }, operator, {});
  assert.deepEqual(events.splice(0), [["band_created", REAL, { first: true }], ["band_created", DEMO, { first: false }]]);

  const members = new MembershipsController({ accept: async () => ({ artistId: REAL, role: "member" }) }, {}, config({}), {}, analytics);
  await members.acceptInvite({ token: "t" }, operator, {});
  assert.deepEqual(events, [["band_joined", REAL, { role: "member" }]]);
});

test("approvals record a pitch or a slate hold, and nothing for other drafts", async () => {
  const { events, analytics } = recorder();
  let row;
  const controller = new ApprovalsController({ approve: async () => row }, membership, roles, analytics);
  const approve = () => controller.approve(ROW, operator, req, REAL, { expectedRevision: 1, contentHash: "a".repeat(64), idempotencyKey: "test-review-key-123" }).catch(() => {});
  row = { id: ROW, actionType: "outbound_email_batch", payload: { campaign: { campaignId: ROW }, drafts: [] } };
  await approve();
  row = { id: ROW, actionType: "outbound_email_send_batch", payload: { campaign: { campaignId: ROW }, drafts: [] } };
  await approve();
  row = { id: ROW, actionType: "booking_hold_request", opportunityId: ROW, payload: {} };
  await approve();
  row = { id: ROW, actionType: "outbound_email_batch", payload: { drafts: [], bookingReplyId: ROW } };
  await approve();
  assert.deepEqual(events, [
    ["pitch_approved", REAL, { approval_id: ROW, send: false }],
    ["pitch_approved", REAL, { approval_id: ROW, send: true }],
    ["hold_confirmed", REAL, { opportunity_id: ROW, source: "slate" }]
  ]);
});

test("holds, bookings, replies, settlements and invoice drafts are recorded with ids and enums only", async () => {
  const { events, analytics } = recorder();
  const holds = new BookingHoldsController({
    place: async (a, id, input, actor, now, onPlaced) => { onPlaced(true); return { id: ROW }; }
  }, membership, roles, analytics);
  await holds.place(ROW, { date: "2027-03-13", expiresOn: "2027-03-01" }, operator, req, REAL);

  const opportunities = new BookingOpportunitiesController(
    { updateStage: async () => ({ id: ROW }) }, membership, roles, analytics
  );
  await opportunities.stage(ROW, { stage: "confirmed", expectedUpdatedAt: "2026-12-01T10:00:00.000Z" }, operator, req, REAL).catch(() => {});

  const replies = new BookingRepliesController(
    {
      patch: async () => ({ id: ROW }),
      analyze: async () => ({ intent: "offer", analysisMode: "rules", summary: "They offered $400" }),
      placeHold: async (a, id, input, label, operatorId, onPlaced) => {
        onPlaced(true);
        return { opportunity: { id: ROW, title: "Example Hall show" }, conflicts: [] };
      }
    }, membership, roles, analytics
  );
  await replies.placeHold(ROW, { date: "2027-03-13", expiresOn: "2027-03-01" }, operator, req, REAL);
  await replies.patch(ROW, { intent: "decline" }, operator, req, REAL);
  await replies.patch(ROW, { processingStatus: "reviewed" }, operator, req, REAL);
  await replies.analyze(ROW, operator, req, REAL);

  let netMinor = -5;
  const settlements = new SettlementsController({ finalizeSettlement: async () => ({ id: ROW, netMinor }) }, membership, roles, analytics);
  await settlements.finalize(ROW, operator, req, REAL, {});

  const money = new ShowMoneyController({ invoiceDraft: async () => ({ to: "booker@venue.example", amountMinor: 40000 }) }, membership, roles, analytics);
  await money.invoiceDraft(ROW, {}, operator, req, REAL);

  assert.deepEqual(events.filter(([name]) => name !== "booking_confirmed"), [
    ["hold_confirmed", REAL, { opportunity_id: ROW, source: "manual" }],
    ["hold_confirmed", REAL, { opportunity_id: ROW, source: "reply" }],
    ["reply_classified", REAL, { category: "decline", source: "person" }],
    ["reply_classified", REAL, { category: "offer", source: "rules" }],
    ["show_settled", REAL, { status: "finalized", outcome: "net_negative" }],
    ["invoice_draft_viewed", REAL, { show_id: ROW, kind: "invoice" }]
  ]);
  const payload = JSON.stringify(events);
  for (const secret of ["venue.example", "40000", "$400", "-5"]) assert.equal(payload.includes(secret), false, secret);
});

/** Each stub reports a change on its first call and none after, as the services do. */
function once() {
  let changed = true;
  return () => { const now = changed; changed = false; return now; };
}

test("confirming a pitch records one booking for the linked opportunity even on a repeated tap", async () => {
  const { events, analytics } = recorder();
  const details = { localStart: "2041-06-15T21:30", timezone: "America/Chicago" };
  const prospect = { venueId: "venue", opportunityId: ROW };
  const pitch = { status: "replied", opportunityId: ROW, prospect };
  let event = null;
  const tx = {
    $executeRaw: async () => {},
    bookingCampaignRecipient: { findFirst: async () => pitch },
    bookingOpportunity: { findFirst: async () => ({ venueId: prospect.venueId }) },
    venue: { findFirst: async () => ({ id: prospect.venueId, name: "June Hall" }) },
    bandEvent: { findUnique: async () => event }
  };
  const service = new BookingOpportunitiesService({ client: { $transaction: (run) => run(tx) } }, { log: async () => {} });
  service.bookedWithin = async (tx, artistId, opportunityId, input, actor, onConfirmed) => {
    onConfirmed?.(true);
    pitch.status = "booked";
    event = { id: "show", artistId, opportunityId, venueId: prospect.venueId, type: "gig", status: "confirmed",
      startsAt: new Date(input.date), timezone: input.timezone };
    return { event };
  };
  const controller = new BookingOpportunitiesController(service, membership, roles, analytics);
  const confirm = () => controller.confirmPitch("campaign", "recipient", details, operator, req, REAL);
  const expected = [["booking_confirmed", REAL, { opportunity_id: ROW, source: "booked" }]];
  assert.deepEqual(await confirm(), { eventId: "show" });
  assert.deepEqual(events, expected);
  assert.deepEqual(await confirm(), { eventId: "show" });
  assert.deepEqual(events, expected);
});

test("holds and bookings are recorded once, and an idempotent repeat records nothing", async () => {
  const { events, analytics } = recorder();
  const show = { date: "2027-03-13", expiresOn: "2027-03-01" };

  const placed = once();
  const holds = new BookingHoldsController({
    place: async (a, id, input, actor, now, onPlaced) => { onPlaced(placed()); return { id: ROW }; }
  }, membership, roles, analytics);
  await holds.place(ROW, show, operator, req, REAL);
  await holds.place(ROW, show, operator, req, REAL);

  const replyPlaced = once();
  const replies = new BookingRepliesController({
    placeHold: async (a, id, input, label, operatorId, onPlaced) => { onPlaced(replyPlaced()); return { opportunity: { id: ROW } }; }
  }, membership, roles, analytics);
  await replies.placeHold(ROW, show, operator, req, REAL);
  await replies.placeHold(ROW, show, operator, req, REAL);

  const staged = once();
  const booked = once();
  const opportunities = new BookingOpportunitiesController({
    updateStage: async (a, id, input, label, operatorId, onConfirmed) => { onConfirmed(staged()); return { id: ROW }; },
    booked: async (a, id, input, label, operatorId, onConfirmed) => { onConfirmed(booked()); return { id: ROW }; }
  }, membership, roles, analytics);
  const stage = { stage: "confirmed", expectedUpdatedAt: "2026-12-01T10:00:00.000Z" };
  await opportunities.stage(ROW, stage, operator, req, REAL);
  await opportunities.stage(ROW, stage, operator, req, REAL);
  await opportunities.booked(ROW, { date: "2027-03-13" }, operator, req, REAL);
  await opportunities.booked(ROW, { date: "2027-03-13" }, operator, req, REAL);

  const accepted = once();
  const deals = new DealFlowController({
    accept: async (a, id, input, actor, now, onConfirmed) => { onConfirmed(accepted()); return { opportunity: { id: ROW } }; }
  }, membership, roles, analytics);
  await deals.accept(ROW, { basis: "their_offer" }, operator, req, REAL);
  await deals.accept(ROW, { basis: "their_offer" }, operator, req, REAL);

  // A slate hold approval moves pending to approved once; the service refuses a repeat.
  const approved = once();
  const approvals = new ApprovalsController({
    approve: async () => {
      if (!approved()) throw new Error("Approval is not pending");
      return { id: ROW, actionType: "booking_hold_request", opportunityId: ROW, payload: {} };
    }
  }, membership, roles, analytics);
  await approvals.approve(ROW, operator, req, REAL, { expectedRevision: 1, contentHash: "a".repeat(64), idempotencyKey: "test-review-key-123" }).catch(() => {});
  await assert.rejects(approvals.approve(ROW, operator, req, REAL, { expectedRevision: 1, contentHash: "a".repeat(64), idempotencyKey: "test-review-key-123" }), /not pending/);

  assert.deepEqual(events.map(([name, , props]) => [name, props.source]), [
    ["hold_confirmed", "manual"], ["hold_confirmed", "reply"],
    ["booking_confirmed", "stage"], ["booking_confirmed", "booked"], ["booking_confirmed", "deal"],
    ["hold_confirmed", "slate"]
  ]);
});

test("a viewer cannot open an invoice draft, so records nothing", async () => {
  const { events, analytics } = recorder();
  const viewerRoles = new RolePolicyService({ client: { artistMembership: { findUnique: async () => ({ role: "viewer" }) } } });
  const money = new ShowMoneyController({ invoiceDraft: async () => ({}) }, membership, viewerRoles, analytics);
  await assert.rejects(money.invoiceDraft(ROW, {}, operator, req, REAL), (error) => error.status === 403);
  assert.deepEqual(events, []);
});

test("shutdown gives up on a lookup that never returns, and records nothing afterwards", { timeout: 10_000 }, async () => {
  const sent = [];
  let lookups = 0;
  let stopped = 0;
  const analytics = new AnalyticsService(
    config({ POSTHOG_KEY: "phc_placeholder" }),
    { client: { artist: { findUnique: () => { lookups += 1; return new Promise(() => {}); } } } },
    () => ({ capture: (message) => sent.push(message), shutdown: async () => { stopped += 1; } })
  );
  analytics.captureFor({ id: USER }, REAL, "today_opened", {});
  const started = Date.now();
  const stopping = analytics.onApplicationShutdown();
  analytics.captureFor({ id: USER }, DEMO, "today_opened", {});
  analytics.captureFor({ id: USER }, null, "sign_in_succeeded", { method: "google" });
  await stopping;
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 1900 && elapsed < 3500, String(elapsed));
  assert.equal(stopped, 1);
  assert.equal(lookups, 1);
  assert.deepEqual(sent, []);
});

test("auth/me says devLogin only for a Dev login session", async () => {
  const auth = new AuthController({ getMe: async () => ({ memberships: [] }) }, config({}), membership, roles);
  assert.deepEqual(await auth.me(operator, req), { memberships: [] });
  assert.deepEqual(await auth.me({ ...operator, devBypass: true }, req), { memberships: [], devLogin: true });
});

test("a failed action records nothing", async () => {
  const { events, analytics } = recorder();
  const holds = new BookingHoldsController({ place: async () => { throw new Error("conflict"); } }, membership, roles, analytics);
  await assert.rejects(holds.place(ROW, { date: "2027-03-13", expiresOn: "2027-03-01" }, operator, req, REAL));
  assert.deepEqual(events, []);
});

test("only the analytics service talks to PostHog, and it sends only built events", () => {
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  const offenders = readdirSync(root, { recursive: true })
    .filter((name) => name.endsWith(".ts") && !name.startsWith("generated") && name !== "observability/analytics.service.ts")
    .filter((name) => /posthog-node|new PostHog|\.capture\(\s*\{|distinctId/.test(readFileSync(`${root}${name}`, "utf8")));
  assert.deepEqual(offenders, []);
  const service = readFileSync(`${root}observability/analytics.service.ts`, "utf8");
  assert.equal(service.match(/\.capture\(\{/g).length, 1);
  assert.match(service, /const built = buildAnalyticsEvent\(/);
  assert.doesNotMatch(service, /console\.|Logger|\.identify\(|alias/);
});
