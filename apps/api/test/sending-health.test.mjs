import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { checkSendingHealth } = require("../dist/booking-agent/sending-health.js");
const { SendingHealthService } = require("../dist/booking-agent/sending-health.service.js");
const { AgentSendGate } = require("../dist/booking-agent/agent-send-gate.js");
const { withComplianceHooks } = require("../dist/booking-agent/outbound-compliance.js");
const { presentApprovalResponse } = require("../dist/approvals/approval-response.js");
const { defaultBookingAgentSettings } = require("@storyboard/shared");

const config = { domain: "example.com", selector: "example", ip: "192.0.2.10",
  mailto: "unsubscribe@example.com", url: "https://example.com/opt-out", postalAddress: "1 Example Lane" };
const records = {
  "example.com": [["v=spf1 ", "ip4:192.0.2.10 -all"]],
  "example._domainkey.example.com": [["v=DKIM1; p=ZXhhbXBsZQ=="]],
  "_dmarc.example.com": [["v=DMARC1; p=reject"]]
};
const resolver = (overrides = {}) => async (name, type) => {
  assert.equal(type, "TXT");
  return { ...records, ...overrides }[name] ?? [];
};
const outcome = ({ checks }) => Object.fromEntries(checks.map(({ id, status }) => [id, status]));

test("healthy domain passes with injected TXT and SPF DNS resolution", async () => {
  const result = await checkSendingHealth(config, { resolver: resolver() });
  assert.equal(result.ready, true);
  assert.equal(result.checks.length, 6);
  assert.ok(result.checks.every(({ status }) => status === "pass"));
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
  assert.doesNotMatch(JSON.stringify(result), /192\.0\.2\.10|ZXhhbXBsZQ|unsubscribe@|opt-out"|1 Example Lane/);
});

test("missing sending IP and monitoring-mode DMARC are warnings", async () => {
  const result = await checkSendingHealth({ ...config, ip: undefined, mailto: undefined }, {
    resolver: resolver({ "_dmarc.example.com": [["v=DMARC1; p=none"]] })
  });
  assert.equal(result.ready, true);
  assert.deepEqual(outcome(result), { domain_configured: "pass", spf: "warn", dkim: "pass", dmarc: "warn",
    unsubscribe: "pass", postal_address: "pass" });
});

test("missing configuration skips DNS and fails compliance checks", async () => {
  const result = await checkSendingHealth({}, { resolver: async () => assert.fail("unexpected DNS lookup") });
  assert.equal(result.ready, false);
  assert.deepEqual(outcome(result), { domain_configured: "fail", spf: "skipped", dkim: "skipped", dmarc: "skipped",
    unsubscribe: "fail", postal_address: "fail" });
});

test("SPF fails for duplicate records, unrestricted all, wrong egress IP and nested lookup overflow", async () => {
  const chain = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`spf-${i}.example.com`,
    [[i < 10 ? `v=spf1 include:spf-${i + 1}.example.com -all` : "v=spf1 ip4:192.0.2.10 -all"]]]));
  for (const entry of [[], [["v=spf1 -all"], ["v=spf1 -all"]], [["v=spf1 +all"]], [["v=spf1 all"]],
    [["v=spf1 ip4:192.0.2.11 -all"]], [["v=spf1 include:spf-0.example.com -all"]]]) {
    const result = await checkSendingHealth(config, { resolver: resolver({ ...chain, "example.com": entry }) });
    assert.equal(result.ready, false);
    assert.equal(outcome(result).spf, "fail");
  }
});

test("missing or revoked DKIM, invalid DMARC and unsafe or empty compliance values fail", async () => {
  for (const dkim of [[], [["v=DKIM1; p="]]]) {
    const result = await checkSendingHealth({ ...config, mailto: "bad@example.com\r\nBcc: x@example.com",
      url: "http://example.com", postalAddress: " " }, {
      resolver: resolver({ "example._domainkey.example.com": dkim, "_dmarc.example.com": [["v=DMARC1; p=invalid"]] })
    });
    assert.equal(result.ready, false);
    for (const id of ["dkim", "dmarc", "unsubscribe", "postal_address"]) assert.equal(outcome(result)[id], "fail");
  }
});

test("a fresh owner refresh enables only the checked band's compliant send decision", async (t) => {
  t.mock.method(Date, "now", () => new Date().getTime());
  const env = {
    BOOKING_AGENT_REAL_SEND_ENABLED: true,
    BOOKING_SENDING_DOMAIN: config.domain, BOOKING_SENDING_DKIM_SELECTOR: config.selector, BOOKING_SENDING_IP: config.ip,
    BOOKING_UNSUBSCRIBE_MAILTO: config.mailto, BOOKING_POSTAL_ADDRESS: config.postalAddress
  };
  const flags = { get: (key) => env[key] };
  const service = new SendingHealthService(flags);
  const gate = new AgentSendGate(flags, service);
  const real = { mode: "real" }, mock = { mode: "mock" };
  const decisionInput = {
    kind: "first_pitch", now: new Date("2031-06-02T15:00:00Z"), sentToday: 0, optOuts: [], pitchHistory: [],
    text: "Example pitch", target: { venueId: "example-hall", email: "booking@example.com" },
    settings: { ...defaultBookingAgentSettings, enabled: true, killSwitchEngaged: false, autonomyLevel: "auto_within_limits" }
  };
  const select = (artistId = "test-band") => gate.gmail({ gmail: real }, decisionInput, mock, { artistId, complianceComplete: true });
  assert.equal(select(), mock);
  await service.refresh("test-band", { resolver: resolver({ "example.com": [] }) });
  assert.equal(select(), mock);
  const refreshed = await service.refresh("test-band", { resolver: resolver() });
  assert.equal(refreshed.postalAddress, config.postalAddress);
  assert.equal(select(), real);
  assert.equal(select("other-band"), mock);
  Date.now.mock.mockImplementation(() => Date.parse(refreshed.checkedAt) + 86_400_001);
  assert.equal(select(), mock);
});

test("compliance hooks preserve message fields and append headers and footer once", () => {
  const original = { subject: "Example pitch", body: "Example message", headers: { "X-Example": "example" } };
  const message = withComplianceHooks(original, config);
  assert.equal(message.complianceComplete, true);
  assert.deepEqual(message.headers, { "X-Example": "example",
    "List-Unsubscribe": "<mailto:unsubscribe@example.com>, <https://example.com/opt-out>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  assert.equal(message.body, "Example message\n\nReply 'unsubscribe' and we won't contact you again.\nPostal address: 1 Example Lane");
  assert.deepEqual(withComplianceHooks(message, config), message);
  assert.deepEqual(withComplianceHooks(original), { ...original, complianceComplete: false });
  const partial = withComplianceHooks(original, { mailto: config.mailto });
  assert.equal(partial.complianceComplete, false);
  assert.equal(partial.headers["List-Unsubscribe"], "<mailto:unsubscribe@example.com>");
  assert.equal(partial.headers["List-Unsubscribe-Post"], undefined);
  assert.match(partial.body, /Reply 'unsubscribe'/);
  assert.equal(withComplianceHooks(original, { postalAddress: config.postalAddress }).complianceComplete, false);
});

test("approval responses hide configured links and limit postal addresses to owners", () => {
  const message = withComplianceHooks({ subject: "Example pitch", body: "Example message" }, config);
  const approval = { actionType: "outbound_email_batch", payload: { bookingAgentCompliance: true,
    drafts: [{ message }], executionResult: { drafts: [{ preview: message.body }] } } };
  assert.doesNotMatch(JSON.stringify(presentApprovalResponse([approval])), /1 Example Lane|unsubscribe@example.com|opt-out/);
  const owner = JSON.stringify(presentApprovalResponse([approval], true));
  assert.match(owner, /1 Example Lane/);
  assert.doesNotMatch(owner, /unsubscribe@example.com|opt-out/);
});
