import test from "node:test";
import assert from "node:assert/strict";
import shared from "../dist/index.js";
import { evaluate, codes, intent } from "./fixtures/outreach/evaluate.mjs";

const unclear = "Hi River Room,\n\nWe're a North Texas trio looking for an opening slot on a Friday in March. We are also talking to local OKC bands about sharing a bill.";
const venue = { venueName: "River Room" };
const direct = "Hi River Room,\n\nWe're looking to play in Oklahoma City in March. Could we open a show you already have booked at River Room?";
const legacy = body => ({ body, intent: null, subject: "OKC in March" });

test("a venue opening request cannot rely on a passing city mention, subject or unverified thread", () => {
  for (const body of [unclear, unclear.replace("local OKC bands", "local bands"), "We're visiting Tulsa. Could we open a show you already have booked at River Room?\n\nWe know musicians in OKC.",
    "We're coming to Dallas to see an OKC band. Could we open a show you already have booked at River Room?"]) {
    assert.ok(codes({ ...legacy(body), threadId: "unverified" }, venue).includes("travel_direction_missing"));
  }
  assert.equal(evaluate(legacy(direct), venue).verdict, "pass");
  assert.ok(codes(legacy(direct.replace("a show you already have booked", "on a Friday")), venue).includes("ask_kind_unstated"));
  assert.ok(codes(legacy(direct + " Could we hold a date and build the bill?"), venue).includes("ask_kind_ambiguous"));
  assert.equal(evaluate({ ...legacy(unclear), threadId: "verified" }, { ...venue, reply: { from: "buyer@example.test", threadId: "verified" } }).verdict, "pass");
  assert.equal(evaluate(legacy("Please confirm the load-in time."), venue).verdict, "pass");
});

test("a band invitation separates the destination from a future return show", () => {
  const ctx = { recipientKind: "local_band", targetCity: "Oklahoma City", homeCity: "Dallas" };
  const vague = "We're from Dallas. Are you open to sharing an OKC bill? We can return the favor in Dallas.";
  assert.ok(codes(legacy(vague), ctx).includes("travel_direction_missing"));
  assert.ok(codes(legacy("We're looking to play in Dallas. Would you share an OKC bill?"), ctx).includes("travel_direction_missing"));
});

test("tailored pitches lead with the destination and use one recipient-specific request", () => {
  for (const kind of ["venue", "promoter", "band"]) {
    const draft = shared.generateTailoredPitch({ id: "sample", name: "River Room", city: "Oklahoma City", kind },
      { bandName: "Paper Lights", homeCity: "Dallas", setLengthMinutes: 30, activePromoUrl: "https://example.test/music" },
      { window: "Friday nights in March" });
    assert.match(draft.subject, /Oklahoma City/);
    assert.match(draft.body, /looking to play in Oklahoma City/i);
    assert.ok(draft.body.indexOf("Oklahoma City") < draft.body.indexOf("?"));
    if (kind === "band") {
      assert.match(draft.body, /share a bill.*Oklahoma City/i);
      assert.match(draft.body, /\n\n[^\n]*show swap in Dallas/);
      assert.doesNotMatch(draft.subject, /Dallas/);
    } else assert.match(draft.body, /open a show you already have booked/i);
    const recipientKind = kind === "band" ? "local_band" : kind;
    const ctx = { ...venue, homeCity: "Dallas", recipientKind };
    assert.equal(evaluate({ ...draft, intent: null }, ctx).verdict, "pass");
    assert.equal(evaluate({ ...draft, intent: { ...intent, recipientKind, askKind: kind === "band" ? "co_bill_with_local" : "open_existing_bill",
      dates: [{ iso: "2027-03-05", flexible: true }] } }, ctx).verdict, "pass");
  }
});

test("city aliases work in both directions and a second booking request stays blocked", () => {
  assert.equal(evaluate(legacy(direct), { ...venue, targetCity: "OKC" }).verdict, "pass");
  assert.equal(evaluate(legacy(direct.replace("looking to play in", "looking for shows in")), venue).verdict, "pass");
  assert.ok(codes(legacy(direct.replace("Oklahoma City", "Dallas")), { ...venue, targetCity: "DFW" }).includes("travel_direction_missing"));
  const mixed = direct.replace("open a show you already have booked", "get a support slot or put together the lineup");
  assert.ok(codes(legacy(mixed), venue).includes("ask_kind_ambiguous"));
});
