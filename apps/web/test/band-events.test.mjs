import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const events = loadWebModule("../src/lib/observability/band-events.ts", { globals: { process } });
const plain = (value) => JSON.parse(JSON.stringify(value));
const {
  BAND_EVENTS,
  bandEventProperties,
  bandTelemetryEnabled,
  bindBandEventTransport,
  captureBandEvent
} = events;

const pii = {
  surface: "booking",
  action: "create",
  email: "travis@example.com",
  name: "Travis Worsham",
  body: "Hi, we would love to play your room next month.",
  message: "Please reply with a hold.",
  venueContact: "booker@venue.example",
  artistName: "Rad Dad",
  phone: "+1 214 555 0100"
};

test("band telemetry is a no-op without a key, without a window, and in tests", () => {
  for (const env of [
    {},
    { posthogKey: "  ", hasWindow: true, nodeEnv: "production" },
    { posthogKey: "phc_project", hasWindow: false, nodeEnv: "production" },
    { posthogKey: "phc_project", hasWindow: true, nodeEnv: "test" }
  ]) {
    assert.equal(bandTelemetryEnabled(env), false);
  }
  assert.equal(bandTelemetryEnabled({ posthogKey: " phc_project ", hasWindow: true, nodeEnv: "production" }), true);

  const calls = [];
  const disabled = captureBandEvent("calendar_ics_copied", { ...pii, surface: "calendar", action: "copy" }, {
    enabled: false,
    capture: (event, properties) => calls.push({ event, properties })
  });
  assert.equal(disabled.sent, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(plain(disabled.properties), { surface: "calendar", action: "copy" });
  assert.equal(JSON.stringify(disabled).includes("travis@example.com"), false);

  bindBandEventTransport(null);
  const unbound = captureBandEvent("stage_mode_opened", pii);
  assert.equal(unbound.sent, false);
  assert.equal(JSON.stringify(unbound).includes("travis"), false);
  assert.equal(JSON.stringify(unbound).includes("@"), false);
});

test("band events send only structural tokens and never PII fields", () => {
  const calls = [];
  const client = {
    enabled: true,
    capture: (event, properties) => calls.push({ event, properties })
  };
  const sent = captureBandEvent("booking_draft_created", {
    ...pii,
    surface: "  Booking  ",
    action: "Create"
  }, client);
  assert.equal(sent.sent, true);
  assert.deepEqual(plain(calls), [{
    event: "booking_draft_created",
    properties: { surface: "booking", action: "create" }
  }]);
  const payload = JSON.stringify(calls);
  for (const secret of ["travis@example.com", "Travis", "Worsham", "booker@venue.example", "214", "love to play", "Rad Dad"]) {
    assert.equal(payload.includes(secret), false, secret);
  }

  calls.length = 0;
  const dropped = captureBandEvent("band_switched", {
    surface: "travis@example.com",
    action: "Travis Worsham",
    email: "travis@example.com"
  }, client);
  assert.equal(dropped.sent, true);
  assert.deepEqual(plain(dropped.properties), {});
  assert.deepEqual(plain(calls), [{ event: "band_switched", properties: {} }]);

  calls.length = 0;
  assert.equal(captureBandEvent("person_identified", pii, client).sent, false);
  assert.deepEqual(plain(calls), []);
  assert.deepEqual(plain(BAND_EVENTS), [
    "band_switched",
    "booking_draft_created",
    "setlist_edited",
    "stage_mode_opened",
    "calendar_ics_copied",
    "grokbot_handoff_created",
    "grokbot_handoff_approved",
    "grokbot_handoff_retried",
    "grokbot_handoff_copied",
    "offer_evaluated",
    "hold_created",
    "show_created",
    "hold_released",
    "show_settled"
  ]);
  assert.deepEqual(plain(bandEventProperties({ surface: "setlist", action: "save", body: "lyrics" })), {
    surface: "setlist",
    action: "save"
  });
});

test("Grok Bot funnel events keep only type and dispatch status", () => {
  const calls = [];
  const client = {
    enabled: true,
    capture: (event, properties) => calls.push({ event, properties })
  };
  const retried = captureBandEvent("grokbot_handoff_retried", {
    type: "reply_chase",
    dispatchStatus: "failed",
    summary: "Call Example Hall about Friday",
    email: "booker@venue.example",
    phone: "+1 214 555 0100",
    venue: "Example Hall",
    token: "secret-bearer-token"
  }, client);
  assert.equal(retried.sent, true);
  assert.deepEqual(plain(retried.properties), { type: "reply_chase", dispatchStatus: "failed" });
  const created = captureBandEvent("grokbot_handoff_created", { type: "research", summary: "Who books here?" }, client);
  assert.deepEqual(plain(created.properties), { type: "research" });
  const approved = captureBandEvent("grokbot_handoff_approved", { type: "negotiate", dispatchStatus: "sent" }, client);
  assert.deepEqual(plain(approved.properties), { type: "negotiate", dispatchStatus: "sent" });
  calls.length = 0;
  const dropped = captureBandEvent("grokbot_handoff_created", {
    type: "Example Hall",
    dispatchStatus: "sent to booker@venue.example"
  }, client);
  assert.deepEqual(plain(dropped.properties), {});
  const payload = JSON.stringify(calls);
  for (const secret of ["Example Hall", "booker@venue.example", "214", "secret-bearer-token", "Friday"]) {
    assert.equal(payload.includes(secret), false, secret);
  }

  calls.length = 0;
  const copied = captureBandEvent("grokbot_handoff_copied", {
    type: "call",
    summary: "Call Example Hall about Friday",
    briefing: "Reach booker@venue.example or +1 214 555 0100",
    venue: "Example Hall",
    email: "booker@venue.example",
    phone: "+1 214 555 0100",
    contact: "Example Booker"
  }, client);
  assert.equal(copied.sent, true);
  assert.deepEqual(plain(copied.properties), { type: "call" });
  assert.deepEqual(plain(calls), [{ event: "grokbot_handoff_copied", properties: { type: "call" } }]);
  const copiedPayload = JSON.stringify(calls);
  for (const secret of ["Example Hall", "booker@venue.example", "214", "Friday", "briefing"]) {
    assert.equal(copiedPayload.includes(secret), false, secret);
  }

  calls.length = 0;
  const disabled = captureBandEvent("grokbot_handoff_copied", { type: "research", summary: "Who books here?" }, {
    enabled: false,
    capture: (event, properties) => calls.push({ event, properties })
  });
  assert.equal(disabled.sent, false);
  assert.deepEqual(plain(disabled.properties), { type: "research" });
  assert.deepEqual(calls, []);
  const thrown = captureBandEvent("grokbot_handoff_copied", { type: "negotiate", venue: "Example Hall" }, {
    enabled: true,
    capture() { throw new Error("posthog down"); }
  });
  assert.equal(thrown.sent, false);
  assert.deepEqual(plain(thrown.properties), { type: "negotiate" });
});

test("booking funnel events keep only a verdict or status and survive a disabled or throwing client", () => {
  const calls = [];
  const client = {
    enabled: true,
    capture: (event, properties) => calls.push({ event, properties })
  };
  const pii = {
    verdict: "strong",
    status: "held",
    venue: "Example Hall",
    date: "2027-03-13",
    amount: "400.00",
    fee: "$400",
    notes: "Two sets and a late load-in",
    email: "booker@venue.example",
    phone: "+1 214 555 0100",
    summary: "Call Example Hall about Friday"
  };
  const offer = captureBandEvent("offer_evaluated", { ...pii, verdict: "below_floor" }, client);
  assert.equal(offer.sent, true);
  assert.deepEqual(plain(offer.properties), { verdict: "below_floor" });
  const hold = captureBandEvent("hold_created", { ...pii, status: "held" }, client);
  assert.deepEqual(plain(hold.properties), { status: "held" });
  const show = captureBandEvent("show_created", { ...pii, status: "confirmed" }, client);
  assert.deepEqual(plain(show.properties), { status: "confirmed" });
  for (const verdict of ["strong", "fair", "pass", "unknown", "unclear"]) {
    assert.deepEqual(plain(captureBandEvent("offer_evaluated", { verdict }, client).properties), { verdict });
  }
  for (const status of ["active", "expiring", "expired", "no_expiry", "draft", "hold", "accepted", "booked"]) {
    assert.deepEqual(plain(captureBandEvent("show_created", { status }, client).properties), { status });
  }
  calls.length = 0;
  const dropped = captureBandEvent("offer_evaluated", {
    verdict: "Example Hall on Friday",
    status: "booker@venue.example",
    venue: "Example Hall",
    notes: "Guarantee $400"
  }, client);
  assert.equal(dropped.sent, true);
  assert.deepEqual(plain(dropped.properties), {});
  assert.deepEqual(plain(calls), [{ event: "offer_evaluated", properties: {} }]);
  const payload = JSON.stringify(calls);
  for (const secret of ["Example Hall", "Friday", "booker@venue.example", "400", "Guarantee", "214"]) {
    assert.equal(payload.includes(secret), false, secret);
  }

  calls.length = 0;
  const disabled = captureBandEvent("hold_created", { status: "held", venue: "Example Hall", email: "booker@venue.example" }, {
    enabled: false,
    capture: (event, properties) => calls.push({ event, properties })
  });
  assert.equal(disabled.sent, false);
  assert.deepEqual(plain(disabled.properties), { status: "held" });
  assert.deepEqual(calls, []);
  const thrown = captureBandEvent("show_created", { status: "draft", notes: "Example Hall $400" }, {
    enabled: true,
    capture() { throw new Error("posthog down"); }
  });
  assert.equal(thrown.sent, false);
  assert.deepEqual(plain(thrown.properties), { status: "draft" });
});

test("hold_released and show_settled keep only closed enum tokens and drop every kind of PII", () => {
  const calls = [];
  const client = {
    enabled: true,
    capture: (event, properties) => calls.push({ event, properties })
  };
  const pii = {
    venue: "Example Hall",
    venueName: "Example Hall",
    title: "Example Hall late show",
    contact: "Example Booker",
    name: "Example Booker",
    email: "booker@venue.example",
    phone: "+1 214 555 0100",
    date: "2027-03-13",
    expiresOn: "2027-02-01",
    fee: "$400",
    amount: "400.00",
    netMinor: "40000",
    grossMinor: "52000",
    notes: "Two sets and a late load-in",
    note: "Released because Example Booker went quiet",
    id: "opportunity-1234567890",
    opportunityId: "opportunity-1234567890",
    settlementId: "settlement-1234567890",
    artistId: "band-1234567890",
    surface: "booking",
    action: "release",
    type: "hold",
    verdict: "strong"
  };
  const released = captureBandEvent("hold_released", { ...pii, reason: "expired", status: "expired" }, client);
  assert.equal(released.sent, true);
  assert.deepEqual(plain(released.properties), { reason: "expired", status: "expired" });
  const settled = captureBandEvent("show_settled", { ...pii, status: "finalized", outcome: "net_positive" }, client);
  assert.deepEqual(plain(settled.properties), { status: "finalized", outcome: "net_positive" });
  for (const reason of ["manual", "expired", "offer_passed", "stage_changed"]) {
    assert.deepEqual(plain(captureBandEvent("hold_released", { reason }, client).properties), { reason });
  }
  for (const status of ["active", "expiring", "expired", "no_expiry"]) {
    assert.deepEqual(plain(captureBandEvent("hold_released", { status }, client).properties), { status });
  }
  for (const outcome of ["net_positive", "net_zero", "net_negative"]) {
    assert.deepEqual(plain(captureBandEvent("show_settled", { outcome }, client).properties), { outcome });
  }
  const payload = JSON.stringify(calls);
  for (const secret of ["Example", "booker@venue.example", "214", "555", "2027", "400", "40000", "52000", "load-in", "quiet", "Released because", "1234567890", "booking", "strong"]) {
    assert.equal(payload.includes(secret), false, secret);
  }

  calls.length = 0;
  // Free text, amounts, and tokens from other events are dropped even under the allowed keys.
  const dropped = [
    captureBandEvent("hold_released", { reason: "Example Booker went quiet", status: "confirmed" }, client),
    captureBandEvent("hold_released", { reason: "booker@venue.example", status: "held" }, client),
    captureBandEvent("hold_released", { reason: "net_positive", status: "finalized" }, client),
    captureBandEvent("show_settled", { status: "confirmed", outcome: "$400 profit" }, client),
    captureBandEvent("show_settled", { status: "expired", outcome: "40000" }, client),
    captureBandEvent("show_settled", { status: "finalized at Example Hall", outcome: "manual" }, client)
  ];
  for (const result of dropped) assert.deepEqual(plain(result.properties), {});
  assert.ok(calls.every(({ properties }) => Object.keys(properties).length === 0));

  // The new keys never ride along on older events.
  assert.deepEqual(plain(captureBandEvent("band_switched", { surface: "today", reason: "manual", outcome: "net_positive" }, client).properties), { surface: "today" });
  assert.deepEqual(plain(captureBandEvent("hold_created", { status: "held", reason: "manual" }, client).properties), { status: "held" });

  calls.length = 0;
  const disabled = captureBandEvent("show_settled", { status: "finalized", outcome: "net_negative", venue: "Example Hall" }, {
    enabled: false,
    capture: (event, properties) => calls.push({ event, properties })
  });
  assert.equal(disabled.sent, false);
  assert.deepEqual(calls, []);
  const thrown = captureBandEvent("hold_released", { reason: "manual", title: "Example Hall show" }, {
    enabled: true,
    capture() { throw new Error("posthog down"); }
  });
  assert.equal(thrown.sent, false);
  assert.deepEqual(plain(thrown.properties), { reason: "manual" });
});

test("stage-editor and settlement emit sites send tokens only, after the server agreed", () => {
  const read = (path) => readFileSync(new URL(`../src/app/(app)/${path}`, import.meta.url), "utf8");
  const editor = read("booking/booking-stage-editor.tsx");
  const saved = editor.indexOf("if (row.stage !== review.stage) throw");
  const released = editor.indexOf('captureBandEvent("hold_released", { reason: "stage_changed" })');
  assert.ok(saved > 0 && released > saved, "hold_released fires only after the saved stage is verified");
  assert.match(editor, /review\.opportunity\.stage === "hold" && row\.stage !== "hold" && row\.stage !== "confirmed"\) captureBandEvent\("hold_released", \{ reason: "stage_changed" \}\)/);
  // Behavior is covered in band-event-emit-sites.test.mjs; this pins that the workspace renders that tested row.
  const ops = read("operations/operations-client.tsx");
  assert.match(ops, /import \{ SettlementRow \} from "\.\/settlement-row";/);
  assert.match(ops, /<SettlementRow key=\{settlement\.id\}/);
  const row = read("operations/settlement-row.tsx");
  assert.match(row, /\.then\(\(saved\) => \{[\s\S]*?const outcome = finalizedNetOutcome\(saved\);\s*\n\s*if \(outcome\) captureBandEvent\("show_settled", \{ status: "finalized", outcome \}\);/,
    "show_settled sends the sign of the server's finalized net only, and only when finalize resolves");
  assert.doesNotMatch(row, /outcome: netMinor/, "the row's own net at click time never decides the sign");
});

test("PostHog startup binds band events to capture and leaves them unbound when PostHog is off", async () => {
  const sent = [];
  const bound = [];
  const client = loadWebModule("../src/lib/observability/client.ts", {
    imports: {
      "./band-events": {
        bindBandEventTransport(capture) {
          bound.push(capture);
        }
      }
    }
  });
  const posthog = {
    init() {},
    capture(event, properties) {
      sent.push({ event, properties });
    }
  };
  assert.deepEqual([...(await client.startClientObservability({ posthogKey: " phc_project " }, {
    sentry: async () => { throw new Error("sentry should stay unloaded"); },
    posthog: async () => ({ default: posthog })
  }))], ["posthog"]);
  assert.equal(bound.length, 1);
  bound[0]("setlist_edited", { surface: "setlist", action: "save" });
  assert.deepEqual(sent, [{ event: "setlist_edited", properties: { surface: "setlist", action: "save" } }]);

  bound.length = 0;
  assert.deepEqual([...(await client.startClientObservability({}, {
    sentry: async () => { throw new Error("sentry should stay unloaded"); },
    posthog: async () => { throw new Error("posthog should stay unloaded"); }
  }))], []);
  assert.deepEqual(bound, []);
});

test("the web image can bake optional Sentry and PostHog keys", () => {
  const dockerfile = readFileSync(new URL("../../../Dockerfile.web", import.meta.url), "utf8");
  for (const name of [
    "NEXT_PUBLIC_SENTRY_DSN",
    "NEXT_PUBLIC_SENTRY_ENVIRONMENT",
    "NEXT_PUBLIC_SENTRY_RELEASE",
    "NEXT_PUBLIC_POSTHOG_KEY",
    "NEXT_PUBLIC_POSTHOG_HOST"
  ]) {
    assert.match(dockerfile, new RegExp(`ARG ${name}=`));
    assert.match(dockerfile, new RegExp(`ENV ${name}=\\$${name}`));
  }
  const buildAt = dockerfile.indexOf("pnpm --filter @storyboard/web build");
  const hostAt = dockerfile.indexOf("ARG NEXT_PUBLIC_POSTHOG_HOST=");
  assert.ok(hostAt > -1 && hostAt < buildAt, "observability args are available to next build");
});
