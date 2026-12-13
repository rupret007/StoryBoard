import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SHOW_FORECAST_COPY, bookingCopyLintViolations, counterOffers, evaluateOffer, formatDealFee, showForecastTextLeaks } from "@storyboard/shared";

const load = async (file) => {
  const module = await import(`../dist/${file}.js`);
  return module.default ?? module;
};
const [{ OfferCoachService }, { OfferCoachController }, { counterOfferDraft }] = await Promise.all([
  load("booking/offer-coach.service"), load("booking/offer-coach.controller"), load("booking/offer-coach-draft")
]);

const version = "c".repeat(64);
const actor = { actorLabel: "owner@example.test", actorOperatorId: "owner" };
const now = new Date("2027-02-01T18:00:00Z");
const input = {
  terms: { kind: "guarantee", guaranteeMinor: 30000, currency: "USD" },
  floor: { amountMinor: 50000, currency: "USD", approved: true },
  driveMinutes: 60, expensesMinor: 4000, date: "2027-03-13",
  members: [{ name: "Example Singer", basisPoints: 5000 }, { name: "Example Drummer", basisPoints: null }]
};
const evaluation = evaluateOffer(input);
const ready = counterOffers(input, evaluation);
const record = {
  id: "deal-1", source: "deal", title: "Example Hall show", subject: "Spring date", to: "booker@venue.example",
  venue: null, contactVenueId: null, opportunityId: null, campaignReplyId: null, providerMessageId: null, threadId: null
};

function harness({ counters = ready, checkVersion = version, waiting = null } = {}) {
  const created = [];
  const seen = [];
  const db = {
    bookingOptOut: { findMany: async () => [] },
    approvalRequest: { findFirst: async () => waiting }
  };
  const approvals = { async createMany(artistId, specs) { created.push({ artistId, ...specs[0] }); return [{ id: "approval-1" }]; } };
  const service = new OfferCoachService({ client: { $transaction: async (run) => run(db) } }, approvals);
  service.bandZone = async () => null;
  service.lockSource = async () => ({ ...record });
  service.checks = async (...args) => {
    seen.push(args[4]);
    return [{ id: record.id, source: "deal", evaluation, version: checkVersion, draftBlocked: null, forecast: null, counters }];
  };
  return { service, created, seen };
}

test("a chosen counter becomes one pending approval with only that amount in the draft", async () => {
  const { service, created, seen } = harness();
  const target = ready.options.find(({ tier }) => tier === "target");
  assert.deepEqual(await service.prepareCounter("band-a", "deal", "deal-1", version, "target", actor, now), { approvalId: "approval-1", reused: false });
  assert.deepEqual(seen, [{ forecast: false }], "the draft path never loads the forecast");
  assert.equal(created.length, 1);
  const [approval] = created;
  assert.equal(approval.status, "pending");
  assert.equal(approval.actionType, "outbound_email_batch");
  assert.equal(approval.title, "Review pay and contract terms · Target counter · Example Hall show");
  assert.equal(approval.payload.counterTier, "target");
  assert.equal(approval.payload.counterAmountMinor, target.amountMinor);
  assert.equal(approval.payload.moneyTermsReview, true);
  assert.equal(approval.payload.offerCoachKey, "deal:deal-1");
  assert.equal(approval.payload.campaign, undefined, "no campaign send mode on a counter");
  const { message } = approval.payload.drafts[0];
  assert.deepEqual(message, {
    to: "booker@venue.example", subject: "Re: Spring date",
    body: `Hi,\n\nThanks for the offer. Would you be open to a ${formatDealFee(target.amountMinor, "USD")} guarantee for the band?`
  });
  assert.deepEqual(bookingCopyLintViolations(message.body), []);
  const outbound = `${message.subject}\n${message.body}`;
  for (const internal of [
    formatDealFee(target.takeHomeMinor, "USD"), ...target.members.flatMap(({ name, amountMinor }) => [name, formatDealFee(amountMinor, "USD")]),
    "Target", "target", "stretch", "safe", "floor", "take-home"
  ]) assert.equal(outbound.includes(internal), false, internal);
});

test("each tier drafts its own server-computed amount", async () => {
  for (const option of ready.options) {
    const { service, created } = harness();
    await service.prepareCounter("band-a", "deal", "deal-1", version, option.tier, actor, now);
    assert.equal(created[0].payload.counterAmountMinor, option.amountMinor);
    assert.ok(created[0].payload.counterAmountMinor >= input.floor.amountMinor);
    assert.match(created[0].payload.drafts[0].message.body, new RegExp(formatDealFee(option.amountMinor, "USD").replace(/[$.]/g, "\\$&")));
  }
});

test("no counter options, a stale check, or another draft waiting means nothing is prepared", async () => {
  const unavailable = harness({ counters: { status: "unavailable", reason: "Ask the owner to approve the fee floor before drafting a counter." } });
  await assert.rejects(unavailable.service.prepareCounter("band-a", "deal", "deal-1", version, "safe", actor, now), /approve the fee floor/);
  const stale = harness({ checkVersion: "d".repeat(64) });
  await assert.rejects(stale.service.prepareCounter("band-a", "deal", "deal-1", version, "safe", actor, now), /offer check changed/);
  const otherTier = harness({ waiting: { id: "waiting", payload: { offerCoachVersion: version, counterTier: "stretch" } } });
  await assert.rejects(otherTier.service.prepareCounter("band-a", "deal", "deal-1", version, "safe", actor, now), /already waiting/);
  const question = harness({ waiting: { id: "waiting", payload: { offerCoachVersion: version } } });
  await assert.rejects(question.service.prepareCounter("band-a", "deal", "deal-1", version, "safe", actor, now), /already waiting/);
  for (const run of [unavailable, stale, otherTier, question]) assert.equal(run.created.length, 0);

  const retry = harness({ waiting: { id: "waiting", payload: { offerCoachVersion: version, counterTier: "safe" } } });
  assert.deepEqual(await retry.service.prepareCounter("band-a", "deal", "deal-1", version, "safe", actor, now), { approvalId: "waiting", reused: true });
  assert.equal(retry.created.length, 0);
});

test("the counter draft drops forecast copy from the subject and carries no forecast numbers", () => {
  const draft = counterOfferDraft(evaluation, ready.options[0].amountMinor, `${SHOW_FORECAST_COPY.heading}: $310.00 / $420.00`);
  assert.equal(draft.subject, "Booking terms");
  assert.deepEqual(showForecastTextLeaks(`${draft.subject}\n${draft.body}`), []);
  assert.equal(/310|420/.test(draft.body), false);
});

test("the counter route takes a tier, never an amount, after membership and mutation checks", async () => {
  const calls = [];
  const coach = { async prepareCounter(...args) { calls.push(["counter", ...args]); return { approvalId: "approval" }; } };
  const membership = { async resolveArtistId(id, session, header) { calls.push(["scope", id, header]); return "verified"; } };
  const roles = { async assertCanMutateWorkflow(id, artistId) { calls.push(["role", id, artistId]); } };
  const controller = new OfferCoachController(coach, membership, roles);
  const operator = { id: "operator", email: "operator@example.test" };
  await controller.prepareCounter("deal", "deal-1", { version, tier: "stretch" }, operator, {}, "requested-band");
  assert.deepEqual(calls, [
    ["scope", "operator", "requested-band"], ["role", "operator", "verified"],
    ["counter", "verified", "deal", "deal-1", version, "stretch", { actorLabel: "operator@example.test", actorOperatorId: "operator" }]
  ]);
  for (const body of [
    { version, tier: "stretch", amountMinor: 1 }, { version, tier: "huge" }, { version }, { version: "nope", tier: "safe" }
  ]) {
    await assert.rejects(controller.prepareCounter("deal", "deal-1", body, operator, {}, "requested-band"), (error) => error.status === 400);
  }
  await assert.rejects(controller.prepareCounter("email", "deal-1", { version, tier: "safe" }, operator, {}, "requested-band"), (error) => error.status === 400);
  const viewer = new OfferCoachController(coach, membership, { async assertCanMutateWorkflow() { throw new Error("Viewer"); } });
  await assert.rejects(viewer.prepareCounter("deal", "deal-1", { version, tier: "safe" }, operator, {}, "requested-band"), /Viewer/);
  assert.equal(calls.filter(([key]) => key === "counter").length, 1);
});
