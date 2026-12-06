import assert from "node:assert/strict";
import test from "node:test";
import { classifyBookingAgentReply as classify } from "../dist/index.js";

const cases = [
  ["opt-out wins over yes", "Re: Test Band", "Yes, let's book it. Also please unsubscribe me.", "opt_out"],
  ["stop emailing", "", "Please stop emailing us.", "opt_out"],
  ["explicit yes", "", "We'd love to have you!", "yes"],
  ["yes with condition is not yes", "", "We'd love to have you if you can bring a PA.", "counter_offer"],
  ["yes with money escalates, not yes", "", "Confirmed. The fee is $300.", null],
  ["date offer alone is not yes", "", "We can offer 2027-03-12, does that work?", "offered_date"],
  ["decline", "", "Thanks, but we're not interested.", "no"],
  ["out of office", "Automatic reply: Away", "I am out of the office until Monday.", "out_of_office"],
  ["quoted pitch does not make a yes", "Re: Test Band", "Who else is on the bill?\n\nOn Mon, Test Band wrote:\n> Confirmed for your room?", "needs_info"],
  ["enthusiastic yes without date or money", "", "Yes! Let's do it.", "yes"],
  ["we're in as a short affirmative", "", "We're in. Excited to host.", "yes"],
  ["unclear", "", "Hmm.", "unknown"]
];

for (const [name, subject, body, expected] of cases) {
  test(`reply classifier: ${name}`, () => {
    const result = classify(subject, body, "2027-01-04");
    if (expected === null) {
      assert.notEqual(result.kind, "yes");
      assert.equal(result.mentionsMoneyOrContract, true);
    } else {
      assert.equal(result.kind, expected);
    }
  });
}
