import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, codes, intent } from "./fixtures/outreach/evaluate.mjs";

test("legacy drafts still need confirmation, real draw and backed guarantees", () => {
  assert.deepEqual(codes({ intent: null, body: "Belle Riots draw 80 people. $150 guarantee." }),
    ["unconfirmed_entity_named", "draw_overstated", "guarantee_unbacked"]);
  assert.deepEqual(codes({ intent: null, body: "Belle Riots" }, { entities: [{ name: "Belle Riots", confirmed: true }] }), []);
  assert.ok(codes({ body: "We’ve played Tulips." }, { entities: [{ name: "Tulips", venue: true }] }).includes("venue_history_unbacked"));
});

test("a reply negotiating an offer is not blocked as an unbacked guarantee", () => {
  const body = "Hi,\n\nThanks for the offer. Would you be open to a $427.37 guarantee for the band?";
  assert.ok(codes({ intent: null, body }).includes("guarantee_unbacked"));
  assert.ok(!codes({ intent: null, body }, { reply: { from: "buyer@example.test", threadId: null } }).includes("guarantee_unbacked"));
});

test("a networking introduction that names an introducer only warns", () => {
  const body = "Hi Belle Riots,\n\nJordan said I should say hi. We would love to trade shows.";
  const entities = [{ name: "Belle Riots", id: "br", confirmed: false, recipient: false, venue: false, played: false }];
  const pitch = evaluate({ body }, { entities });
  assert.equal(pitch.findings.find(f => f.code === "unconfirmed_entity_named")?.severity, "block");
  const legacy = evaluate({ intent: null, body }, { entities });
  assert.equal(legacy.findings.find(f => f.code === "unconfirmed_entity_named")?.severity, "warn");
  const intro = evaluate({ intent: null, body }, { entities, networking: true });
  assert.equal(intro.findings.find(f => f.code === "unconfirmed_entity_named")?.severity, "warn");
  assert.notEqual(intro.verdict, "block");
});

test("a saved name that is an ordinary word does not flag legacy drafts", () => {
  const entities = [{ name: "Will", id: "w", confirmed: false, recipient: false, venue: false, played: false }];
  assert.ok(!codes({ intent: null, body: "Hi, we will be in touch soon." }, { entities }).includes("unconfirmed_entity_named"));
  assert.ok(codes({ body: "Hi, we will bring Will along." }, { entities }).includes("unconfirmed_entity_named"));
});
