import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {
  ANALYTICS_EVENTS,
  BAND_EVENT_NAMES,
  analyticsNetOutcome,
  buildAnalyticsEvent,
  isAnalyticsId,
  isDeniedAnalyticsKey,
  sanitizeAnalyticsCapture,
  sanitizeAnalyticsProperties
} = require("../dist/index.js");

const BAND = "cm4qz8k2b0000abcd1234efgh";
const OTHER = "0190f2a4-7c1e-7d2b-9a3f-abcdefabcdef";

const FUNNEL = [
  "setup_completed", "first_social_draft", "first_campaign_plan", "first_booking_draft",
  "approval_card_started", "approval_card_outcome",
  "sign_in_succeeded", "band_created", "band_joined", "role_change_outcome", "today_opened", "pitch_drafted", "pitch_approved", "reply_classified",
  "hold_confirmed", "booking_confirmed", "show_settled", "money_page_viewed", "invoice_draft_viewed", "manager_suggestion_feedback",
  "booking_answer_started", "booking_answer_outcome",
  "booking_request_started", "booking_request_outcome",
  "festival_search_started", "festival_search_outcome",
  "routine_compile_started", "routine_compile_outcome", "routine_trial_started", "routine_trial_outcome"
];

/** One valid value for a spec, so every allow-list is exercised. */
function sample(spec) {
  if (spec.kind === "id") return BAND;
  if (spec.kind === "enum") return spec.values[0];
  if (spec.kind === "bool") return true;
  return 3;
}

test("the catalog holds the funnel events and the older band events, each with is_demo", () => {
  for (const name of [...FUNNEL, ...BAND_EVENT_NAMES]) {
    assert.ok(ANALYTICS_EVENTS[name], name);
    assert.deepEqual(ANALYTICS_EVENTS[name].is_demo, { kind: "bool" }, name);
  }
  assert.equal(Object.keys(ANALYTICS_EVENTS).length, new Set([...FUNNEL, ...BAND_EVENT_NAMES]).size);
});

test("no allow-list names a private field, and id and count keys are named as such", () => {
  for (const [event, props] of Object.entries(ANALYTICS_EVENTS)) {
    for (const [key, spec] of Object.entries(props)) {
      assert.equal(isDeniedAnalyticsKey(key), false, `${event}.${key}`);
      if (spec.kind === "id") assert.match(key, /_id$/, `${event}.${key}`);
      if (spec.kind === "count") assert.match(key, /_count$/, `${event}.${key}`);
    }
  }
  for (const key of [
    "email", "e_mail", "name", "venue_name", "artistName", "phone", "phone_number", "body", "subject", "message", "notes",
    "amount", "amount_minor", "feeMinor", "price", "net", "total", "address", "venue_contact", "title", "url", "ip", "token"
  ]) {
    assert.equal(isDeniedAnalyticsKey(key), true, key);
  }
  for (const key of ["band_id", "is_demo", "campaign_id", "dispatchStatus", "show_id", "helpful"]) assert.equal(isDeniedAnalyticsKey(key), false, key);
});

test("every event keeps exactly its allow-list", () => {
  for (const [event, specs] of Object.entries(ANALYTICS_EVENTS)) {
    const props = Object.fromEntries(Object.entries(specs).map(([key, spec]) => [key, sample(spec)]));
    assert.deepEqual(buildAnalyticsEvent(event, props, { strict: true }), { event, properties: props }, event);
    const noisy = { ...props, email: "booker@venue.example", venue: "Example Hall", amount_minor: 40000, extra_id: BAND, $set: { a: 1 } };
    assert.deepEqual(buildAnalyticsEvent(event, noisy), { event, properties: props }, `${event} strips extras`);
  }
});

test("anything outside the allow-list is dropped at runtime and throws in strict mode", () => {
  const base = { band_id: BAND, is_demo: false };
  const bad = [
    { extra: true },
    { band_id: "booker@venue.example" },
    { band_id: "Example Hall on Friday" },
    { band_id: "2145550100" },
    { band_id: "+1 214 555 0100" },
    { band_id: "example-hall" },
    { band_id: "a1".repeat(100) },
    { band_id: 12345678 },
    { band_id: { id: BAND } },
    { fee: 400 },
    { fee_minor: 40000 },
    { amount_minor: 40000 },
    { venue_name: "Example Hall" },
    { email: "booker@venue.example" },
    { message: "We would love to play your room. ".repeat(6) },
    { is_demo: "false" },
    { first: Number.NaN },
    { first: Number.POSITIVE_INFINITY },
    { first: 1 }
  ];
  for (const patch of bad) {
    const props = { ...base, first: true, ...patch };
    const key = Object.keys(patch)[0];
    const built = buildAnalyticsEvent("band_created", props);
    if (key === "is_demo") assert.equal(built, null);
    else {
      assert.equal(built.properties[key] === patch[key], false, JSON.stringify(patch));
      for (const value of Object.values(built.properties)) assert.ok(value === BAND || typeof value === "boolean", JSON.stringify(patch));
    }
    assert.throws(() => buildAnalyticsEvent("band_created", props, { strict: true }), /Analytics payload rejected/, JSON.stringify(patch));
  }
  assert.equal(buildAnalyticsEvent("person_identified", { is_demo: true }), null);
  assert.equal(buildAnalyticsEvent("__proto__", { is_demo: true }), null);
  assert.throws(() => buildAnalyticsEvent("person_identified", { is_demo: true }, { strict: true }), /unknown event/);
  assert.equal(buildAnalyticsEvent("today_opened", { band_id: BAND }), null, "is_demo is required");
  assert.deepEqual(sanitizeAnalyticsProperties("today_opened", "booker@venue.example"), {});
  assert.deepEqual(sanitizeAnalyticsProperties("today_opened", { constructor: "x", toString: "y" }), {});
  assert.throws(
    () => buildAnalyticsEvent("today_opened", { band_id: "booker@venue.example", is_demo: true }, { strict: true }),
    (error) => !error.message.includes("venue.example"),
    "the error names the key and never the value"
  );
});

test("a settled net leaves as a sign, never an amount", () => {
  assert.equal(analyticsNetOutcome(125), "net_positive");
  assert.equal(analyticsNetOutcome(0), "net_zero");
  assert.equal(analyticsNetOutcome(-1), "net_negative");
  for (const value of [undefined, null, "40000", 12.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
    assert.equal(analyticsNetOutcome(value), undefined, String(value));
  }
});

test("replies carry the category enum only", () => {
  const built = buildAnalyticsEvent("reply_classified", { category: "offer", is_demo: false });
  assert.deepEqual(built.properties, { category: "offer", is_demo: false });
  assert.deepEqual(buildAnalyticsEvent("reply_classified", { category: "They offered $400", is_demo: false }).properties, { is_demo: false });
});

test("ids are cuid or uuid shaped", () => {
  for (const value of [BAND, OTHER, "show-1-abcdef"]) assert.equal(isAnalyticsId(value), true, value);
  for (const value of ["", "short1", "UPPERCASE1ID", "a@b12345678", "has space 1234", "12345678901", "nodigitshere", null, 12345678]) {
    assert.equal(isAnalyticsId(value), false, String(value));
  }
});

test("a browser capture is reduced to routing keys and the event's own properties", () => {
  const capture = {
    uuid: "u1",
    event: "today_opened",
    properties: {
      token: "phc_placeholder", distinct_id: BAND, $session_id: OTHER, $current_url: "https://web.storyboard.test/dashboard",
      $title: "Example Hall", $ip: "203.0.113.7", band_id: BAND, is_demo: true, venue: "Example Hall"
    },
    $set: { email: "booker@venue.example" },
    $set_once: { $initial_current_url: "https://web.storyboard.test/x" }
  };
  assert.deepEqual(sanitizeAnalyticsCapture(capture), {
    uuid: "u1",
    event: "today_opened",
    properties: { token: "phc_placeholder", distinct_id: BAND, $session_id: OTHER, band_id: BAND, is_demo: true }
  });
  assert.deepEqual(sanitizeAnalyticsCapture({
    event: "$identify",
    properties: { distinct_id: BAND, $anon_distinct_id: OTHER, email: "booker@venue.example", name: "Travis" },
    $set: { email: "booker@venue.example" }
  }), { event: "$identify", properties: { distinct_id: BAND, $anon_distinct_id: OTHER } });
  for (const event of ["$pageview", "$pageleave", "$autocapture", "$set", "$exception", "$snapshot", "made_up"]) {
    assert.equal(sanitizeAnalyticsCapture({ event, properties: { is_demo: true } }), null, event);
  }
  assert.equal(sanitizeAnalyticsCapture({ event: "today_opened", properties: { band_id: BAND } }), null);
  assert.equal(sanitizeAnalyticsCapture(null), null);
});
