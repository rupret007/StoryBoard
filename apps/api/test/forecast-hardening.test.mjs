import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SHOW_FORECAST_COPY, SHOW_FORECAST_POLICY } from "@storyboard/shared";

const load = async (file) => {
  const module = await import(`../dist/${file}.js`);
  return module.default ?? module;
};
const [{ loadOfferContexts }, { offerCoachDraft }, { parseOutboundPayload }, { OfferCoachService }] = await Promise.all([
  load("booking/offer-coach-context"), load("booking/offer-coach-draft"), load("approvals/approvals.service"), load("booking/offer-coach.service")
]);

/** Flip the shared policy for one check and always put it back. */
async function withOutbound(value, run) {
  const policy = SHOW_FORECAST_POLICY;
  try {
    policy.outbound = value;
    return await run();
  } finally {
    policy.outbound = false;
  }
}

function fakeDb() {
  const calls = [];
  const none = async () => null;
  const list = async () => [];
  return {
    calls,
    bandBookingRules: { findUnique: none },
    artistBookingProfile: { findUnique: none },
    bandMember: { findMany: list },
    dealOffer: { findMany: list },
    expense: { findMany: list },
    managerSettings: { findUnique: async () => { calls.push("settings"); return { timezone: "America/Chicago" }; } },
    bandEvent: { findMany: async (args) => { calls.push(`events:${args.take}`); return []; } }
  };
}

const source = { venue: null, eventId: null, opportunityId: null, date: null, currency: "USD", terms: null };
const now = new Date("2026-12-01T00:00:00Z");

test("forecast: false skips the 250-show read and the zone lookup, and leaves the offer context unchanged", async () => {
  const withForecast = fakeDb();
  const [on] = await loadOfferContexts(withForecast, "band-a", [source], now);
  assert.deepEqual(withForecast.calls.sort(), ["events:250", "settings"]);
  assert.equal(on.forecast.status, "not_enough");

  const without = fakeDb();
  const [off] = await loadOfferContexts(without, "band-a", [source], now, { forecast: false });
  assert.deepEqual(without.calls, [], "no past-show read and no settings read for the forecast");
  assert.equal(off.forecast, null);
  assert.deepEqual(off.context, on.context);
  assert.deepEqual(off.notes, on.notes);
});

test("prepare asks for the offer check without the forecast", async () => {
  const seen = [];
  const prisma = { client: { $transaction: async (run) => run({}) } };
  const service = new OfferCoachService(prisma, {});
  service.bandZone = async () => null;
  service.lockSource = async () => ({ id: "record", source: "campaign" });
  service.checks = async (...args) => { seen.push(args[4]); return []; };
  await assert.rejects(service.prepare("band-a", "campaign", "record", "a".repeat(64), { actorLabel: "owner", actorOperatorId: "op" }, now),
    /offer check changed/);
  assert.deepEqual(seen, [{ forecast: false }]);
});

const evaluation = { currency: "USD", nextStep: { kind: "counter", amountMinor: 50000 } };

test("the offer-coach draft drops a disguised forecast subject and reads the policy on every draft", async () => {
  for (const subject of ["Ｓｈｏｗ ｆｏｒｅｃａｓｔ for Friday", "Show fore\u200Bcast for Friday", "Shоw fоrеcаst for Friday", "\u202EShow forecast\u202C"]) {
    assert.equal(offerCoachDraft(evaluation, subject).subject, "Booking terms", JSON.stringify(subject));
  }
  assert.equal(offerCoachDraft(evaluation, "Friday at Example Hall").subject, "Re: Friday at Example Hall");
  await withOutbound("true", () => assert.equal(offerCoachDraft(evaluation, "Show forecast for Friday").subject, "Booking terms", "anything but true fails closed"));
  await withOutbound(true, () => assert.equal(offerCoachDraft(evaluation, "Show forecast for Friday").subject, "Re: Show forecast for Friday"));
  assert.equal(offerCoachDraft(evaluation, "Show forecast for Friday").subject, "Booking terms", "restored policy blocks again");
});

const payload = (subject, body) => ({ drafts: [{ venueId: "venue-1", message: { to: "booker@venue.example", subject, body } }] });

test("approval payloads with forecast copy, even disguised, are refused while the policy says outbound: false", async () => {
  assert.equal(parseOutboundPayload(payload("Friday", "Hi,\n\nThanks for the offer.")).drafts.length, 1);
  for (const body of [
    `Hi,\n\n${SHOW_FORECAST_COPY.bandNet}: $300.00 / $400.00 / $500.00`,
    "Hi,\n\nＦｏｒｅｃａｓｔ ｐａｉｄ ｄｒａｗ: 80",
    "Hi,\n\nForecast band take\u2013home: $400.00",
    "Hi,\n\nlow \u2215 likely \u2215 high"
  ]) {
    assert.throws(() => parseOutboundPayload(payload("Friday", body)), (error) => error.status === 400 && /internal only/.test(error.message), JSON.stringify(body));
  }
  assert.throws(() => parseOutboundPayload(payload("Sh\u00ADow forecast", "Hi")), /internal only/);
  const leak = payload("Friday", `${SHOW_FORECAST_COPY.draw}: 80`);
  await withOutbound(1, () => assert.throws(() => parseOutboundPayload(leak), /internal only/));
  await withOutbound(true, () => assert.equal(parseOutboundPayload(leak).drafts.length, 1, "the guard follows the policy object at call time"));
  assert.throws(() => parseOutboundPayload(leak), /internal only/);
  assert.equal(SHOW_FORECAST_POLICY.outbound, false);
});
