import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { dealNextStep, formatDealSummaryCopyText } = loadWebModule("../src/lib/booking-deal-copy.ts");
const NOW = new Date("2026-12-12T18:00:00.000Z");

function assertPlain(text) {
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === 0x0a) continue;
    assert.equal(code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f), false, `control ${code.toString(16)}`);
  }
  assert.equal(/[\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/.test(text), false);
  assert.equal(text.includes("@"), false);
  assert.equal(text.includes("http"), false);
}

test("deal summary copy redacts contact details and keeps the UTC target day", () => {
  const text = formatDealSummaryCopyText({
    id: "deal-secret",
    title: "Email pat\u200B@example.com\u202E about https://files.example/rider",
    stage: "offer",
    targetDate: "2026-12-12T00:00:00.000Z",
    proposedFeeMinor: 50000,
    proposedCurrency: "USD",
    negotiationConditions: "Call 555\u00AD010\u00AD0199 or see javascript:alert(1)",
    venue: { name: "Example Hall", city: "Dallas" },
    email: "pat@example.test"
  }, { canManage: true, now: NOW });
  assertPlain(text);
  assert.match(text, /Deal summary/);
  assert.match(text, /Title: Email \[redacted\] about \[redacted\]/);
  assert.match(text, /Venue: Example Hall · Dallas/);
  assert.match(text, /Dec 12, 2026/);
  assert.match(text, /Target date is today/);
  assert.equal(text.includes("Dec 11"), false);
  assert.match(text, /Stage: Offer/);
  assert.match(text, /Terms: USD 500\.00/);
  assert.match(text, /Conditions: Call \[redacted\] or see \[redacted\]/);
  assert.match(text, /Next: Review terms/);
  assert.equal(text.includes("deal-secret"), false);
  assert.equal(text.includes("pat@"), false);
  assert.equal(text.includes("555"), false);
  assert.equal(text.includes("javascript"), false);

  const hold = formatDealSummaryCopyText({ title: "Trees", stage: "hold", venue: null }, { canManage: false, now: NOW });
  assert.match(hold, /No venue/);
  assert.match(hold, /No target date/);
  assert.match(hold, /An owner or member can record the show/);
  assert.equal(hold.includes("Terms:"), false);
  assert.equal(dealNextStep("hold", true).includes("record the confirmed show"), true);
});
