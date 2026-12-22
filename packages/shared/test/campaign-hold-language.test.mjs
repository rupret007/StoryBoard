import test from "node:test";
import assert from "node:assert/strict";
import shared from "../dist/index.js";
import { holdCases } from "./cases/campaign-hold-language.mjs";

const read = (body, facts) => shared.readCampaignReply({
  fromEmail: "booking@example.test",
  subject: "Re: Booking inquiry",
  body,
  receivedAt: "2026-12-09T18:00:00.000Z"
}, facts);

for (const [body, dates, holds] of holdCases) {
  test(body, () => {
    const reply = read(body);
    assert.deepEqual(reply.offeredDates, dates);
    assert.deepEqual(reply.holds, holds);
    if (dates.length) {
      assert.ok(["offered_date", "offer"].includes(reply.kind));
      assert.equal(reply.proposedDate, `${dates[0]}T12:00:00.000Z`);
    } else {
      assert.equal(reply.proposedDate, null);
    }
    if (holds.some((hold) => hold.challenged)) assert.match(reply.recommendedNextAction, /challenge/i);
  });
}

test("fee, door deal and split after costs are terms for review", () => {
  const guarantee = read("Jan 9 is being held for another act, but Jan 16 pays $450.");
  assert.equal(guarantee.proposedFeeMinor, 45000);
  const door = read("Jan 16 is open. It's a door deal.");
  assert.equal(door.materialConditions, "door deal");
  const split = read("Would you take Jan 16? It's 80/20 after costs.");
  assert.equal(split.kind, "offer");
  assert.equal(split.materialConditions, "80/20 after costs");
  assert.equal(split.proposedFeeMinor, null);
  assert.equal(split.suggestedReply, null);
});

test("a contract requirement stays with a person even when saved dates would answer the other question", () => {
  const reply = read("What dates could you do? We'll need a signed contract.", {
    signerName: "Example Band", openDates: ["2027-01-09", "2027-01-16"]
  });
  assert.equal(reply.needsTermsReview, true);
  assert.equal(reply.suggestedReply, null);
  assert.match(reply.recommendedNextAction, /review.+contract/i);
});

test("a venue withdrawing a hold can put the date before or after the withdrawal", () => {
  for (const body of [
    "We can no longer hold April 17 for you.",
    "We are no longer able to hold April 17 for you.",
    "We can't hold April 17 for you anymore.",
    "Your hold on April 17 has been released.",
    "We had to release the April 17 hold.",
    "We cannot extend the hold for April 17."
  ]) {
    for (const result of [read(body), shared.readLoggedReply(body, "2026-12-09")]) {
      assert.equal(result.intent, "unknown", body);
      assert.equal(result.proposedDate, null, body);
      assert.match(result.reviewAction ?? result.recommendedNextAction, /hold/i, body);
    }
  }
  assert.deepEqual(read("Can you play our record release on April 17?").offeredDates, ["2027-04-17"]);
});

test("a venue offering a hold in a question or a statement needs an answer first", () => {
  for (const body of ["We could put you on first hold for April 17.", "Could we offer you a first hold for April 17?"]) {
    const reply = read(body);
    assert.equal(reply.intent, "unknown");
    assert.match(reply.recommendedNextAction, /proposed first hold/i);
    assert.deepEqual(reply.holds, []);
    assert.equal(shared.readLoggedReply(body, "2026-12-09").intent, "unknown");
  }
});
