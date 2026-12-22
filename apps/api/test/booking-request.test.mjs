import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import answerModule from "../dist/manager/ask-storyboard-answer.js";
import serviceModule from "../dist/manager/ask-storyboard.service.js";

const question = "Find us a Friday or Saturday opening slot in Oklahoma City in March 2027. Check who we know, prepare a pitch and help us promote the show if we get booked.";

test("Home and Duder recognize a one-time booking goal separately from status, social and hold actions", () => {
  const intent = q => answerModule.askIntent(q).kind;
  assert.equal(intent(question), "booking_request");
  assert.equal(intent("Book a show"), "booking_request");
  assert.equal(intent("Find us an opening slot in Tulsa on Thursdays in April 2027."), "booking_request");
  assert.equal(intent("Who should we pitch in this market?"), "market_pitch");
  assert.equal(intent("What is our next show?"), "next_show");
  assert.equal(intent("Release the hold for the opening slot in March"), "overview");
  assert.equal(intent("Post an announcement about our opening slot in Tulsa."), "social_status");
  assert.equal(intent("What's pending for OKC?"), "pending");
});

test("a booking request is private, scoped, provider-free and carries no action or approval", async () => {
  const audit = [];
  const client = {
    artist: { findUniqueOrThrow: async ({where}) => {
      assert.equal(where.id, "one");
      return { name: "Example Act" };
    }},
    managerSettings: { findUnique: async ({where}) => {
      assert.equal(where.artistId, "one");
      return {timezone:"America/Denver"};
    }}
  };
  const service = new serviceModule.AskStoryBoardService(
    { client }, { log: async event => audit.push(event) },
    { answerRecordedQuestion: async () => assert.fail("never forward a private booking request") }, {}, {}
  );
  const response = await service.ask("one", {id:"member",email:"member@example.test"}, question, new Date("2027-01-05T06:30:00Z"));
  assert.equal(response.mode,"deterministic");
  assert.equal(response.bandName,"Example Act");
  assert.equal(response.bookingPlan.today,"2027-01-04");
  assert.equal(response.bookingPlan.request.city,"Oklahoma City");
  assert.equal(response.proposal,null);
  assert.equal(response.approvalId,undefined);
  assert.equal(audit.length,1);
  assert.equal(audit[0].artistId,"one");
  assert.equal(audit[0].metadata.intent,"booking_request");
  assert.doesNotMatch(JSON.stringify(audit),/Oklahoma City|opening slot|Check who we know/i);
});

for (const [text, expected] of [
  ["Find our next show", "next_show"],
  ["Find average show pay", "money"],
  ["Find missing lyrics for the next show", "missing_lyrics"],
  ["Need a Friday show in Tulsa", "booking_request"],
  ["We need a Friday gig in Portland", "booking_request"]
]) {
  test("Ask chooses " + expected + " for " + text, () => {
    assert.equal(answerModule.askIntent(text).kind, expected);
  });
}
