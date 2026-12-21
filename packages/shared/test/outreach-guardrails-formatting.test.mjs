import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, codes, intent } from "./fixtures/outreach/evaluate.mjs";
import shared from "../dist/index.js";

test("the checker and fixer agree on protected tokens and prose", () => {
  for (const value of ["Jean-Luc", "Wu-Tang", "2027-01-15", "Jan-15", "7-10 PM", "$300-500", "https://example.test/a-b", "a-b@example.test"]) {
    assert.deepEqual(codes({ intent: null, body: value }), []);
  }
  for (const dash of "-‐‑‒–—―−") {
    const body = "45" + dash + "minute set";
    assert.equal(shared.stripDashesPreservingLinks(body), "45 minute set");
    assert.deepEqual(codes({ intent: null, body, subject: body }), ["dash_in_subject", "dash_in_prose"]);
    assert.deepEqual(codes({ intent: null, body }, { noDashes: false }), []);
  }
  assert.equal(evaluate({ intent: null, body: "Listen at https://example.test" }).verdict, "warn");
});

test("list bullets are not dashes, and dashes only block pitches that declare their intent", () => {
  const list = "Please confirm:\n\n- How long is our set?\n- What time are doors?";
  assert.ok(!codes({ intent: null, body: list }).some(code => code.startsWith("dash_")));
  const legacy = evaluate({ intent: null, subject: "Booking inquiry - Campaign Artist", body: "We play a 45-minute set." });
  assert.notEqual(legacy.verdict, "block");
  assert.deepEqual(legacy.findings.filter(f => f.code.startsWith("dash_")).map(f => f.severity), ["warn", "warn"]);
  const declared = evaluate({ subject: "Booking inquiry - Campaign Artist", body: "We play a 45-minute set." });
  assert.equal(declared.verdict, "block");
  assert.deepEqual(declared.findings.filter(f => f.code.startsWith("dash_")).map(f => f.severity), ["block", "block"]);
  const reply = evaluate({ subject: "Re: Booking \u2014 Stalemate", body: "Thanks, that works." },
    { reply: { from: "buyer@example.test", threadId: null } });
  assert.ok(reply.findings.filter(f => f.code.startsWith("dash_")).every(f => f.severity === "warn"));
});

test("a pitch signed with the band name is not a signer mismatch when a reply signer is saved", () => {
  const body = "Hi there,\n\nWe would love to play. See https://example.test/music\n\nThanks,\nStalemate";
  assert.ok(!codes({ intent: null, body }, { signerName: "Jeff", bandName: "Stalemate" }).includes("sender_persona_mismatch"));
  assert.ok(codes({ intent: null, body: body.replace("Stalemate", "Someone Else") }, { signerName: "Jeff", bandName: "Stalemate" }).includes("sender_persona_mismatch"));
});
