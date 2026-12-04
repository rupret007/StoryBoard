import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { readReplyIntent, routeTriageItem, wordSignals, opposingSignals, bookingCopyLintViolations, REPLY_INTENT_MIN_CONFIDENCE } =
  await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const campaign = (patch) => readReplyIntent({ source: "campaign", stored: "interested", confidence: 0.9, setByPerson: false, text: "Sounds great.", ...patch });
const agent = (patch) => readReplyIntent({ source: "agent", stored: "yes", confidence: 0.95, setByPerson: false, text: "You're booked for the 13th.", ...patch });

test("stored reads map onto yes, maybe, no, question, counter and unclear without inventing a yes", () => {
  assert.deepEqual(["interested", "offer", "needs_info", "decline", "out_of_office", "unknown"].map((stored) => campaign({ stored, text: "" }).intent),
    ["maybe", "counter", "question", "no", "unclear", "unclear"]);
  assert.deepEqual(["yes", "no", "counter_offer", "needs_info", "offered_date", "opt_out", "auto_reply", "bounce_hard"].map((stored) => agent({ stored, text: "" }).intent),
    ["yes", "no", "counter", "question", "maybe", "no", "unclear", "unclear"]);
});

test("a confident read is suggested, and says how sure it is", () => {
  const read = campaign({ stored: "offer", confidence: 0.82, text: "We can offer $400 and the door." });
  assert.equal(read.route, "suggest");
  assert.equal(read.reader, "model");
  assert.equal(read.confidence, 0.82);
  assert.deepEqual(read.reasons, ["Read as a counter or offer at 82% confidence.", "Sure enough to suggest a next step. You still decide."]);
  assert.ok(read.wordSignals.includes("counter"));
});

test("low confidence, unclear, or nothing read goes to the owner with no suggested answer", () => {
  const low = campaign({ confidence: 0.45 });
  assert.equal(REPLY_INTENT_MIN_CONFIDENCE, 0.6);
  assert.equal(low.route, "owner");
  assert.match(low.reasons.at(-1), /Below the 60% line, so it goes to you to read; no answer is suggested\./);
  assert.equal(campaign({ confidence: 0.6 }).route, "suggest", "the line itself is sure enough");
  assert.equal(campaign({ stored: "unknown" }).route, "owner");
  const none = campaign({ stored: null, confidence: null });
  assert.deepEqual([none.route, none.reader, none.confidence], ["owner", "none", null]);
  assert.equal(agent({ confidence: Number.NaN }).route, "owner", "a broken number is not trusted");
});

test("wording that points the other way caps confidence and routes to the owner", () => {
  const read = campaign({ stored: "interested", confidence: 0.95, text: "Thanks, but we'll pass this time." });
  assert.equal(read.confidence, 0.4);
  assert.equal(read.route, "owner");
  assert.match(read.reasons[1], /The wording reads more like a no, so the read is not trusted\./);
  const no = agent({ stored: "no", confidence: 0.9, text: "Actually, you're booked! See you then." });
  assert.equal(no.route, "owner");
  const mixed = campaign({ stored: "offer", text: "We'll pass on Friday, but we can offer $300 for Thursday." });
  assert.equal(mixed.route, "suggest", "a no next to an offer is not a conflict");
});

test("contradictions are checked for every read, not only yes against no", () => {
  const passQuestion = campaign({ stored: "needs_info", confidence: 0.9, text: "Thanks, but we'll pass." });
  assert.deepEqual([passQuestion.intent, passQuestion.route, passQuestion.confidence], ["question", "owner", 0.4]);
  assert.match(passQuestion.reasons[1], /The wording reads more like a no, so the read is not trusted\./);
  const offerNo = campaign({ stored: "decline", confidence: 0.9, text: "We can offer $400." });
  assert.deepEqual([offerNo.intent, offerNo.route, offerNo.confidence], ["no", "owner", 0.4]);
  assert.match(offerNo.reasons[1], /The wording reads more like a counter or offer, so the read is not trusted\./);
  assert.equal(campaign({ stored: "decline", confidence: 0.9, text: "Maybe in the spring." }).route, "owner", "a no against a maybe");
  assert.equal(campaign({ stored: "needs_info", confidence: 0.9, text: "You're booked for the 13th." }).route, "owner", "a question against a yes");
  assert.equal(campaign({ stored: "needs_info", confidence: 0.9, text: "We can offer $300 and the door." }).route, "owner", "a question against an offer with no question in it");
  assert.equal(agent({ stored: "needs_info", confidence: 0.9, text: "Not a fit for us." }).route, "owner", "agent reads are checked the same way");
  // Wording that backs the read keeps it, even next to other words.
  assert.equal(campaign({ stored: "needs_info", confidence: 0.9, text: "What is your guarantee?" }).route, "suggest");
  assert.equal(campaign({ stored: "decline", confidence: 0.9, text: "No thanks, we can offer nothing this year." }).route, "suggest");
  assert.equal(agent({ stored: "yes", confidence: 0.9, text: "You're booked, $400 guarantee." }).route, "suggest");
  // The full table: each read against each lone signal.
  const opposed = {
    yes: ["no"], maybe: ["no"], counter: ["no"], no: ["yes", "maybe", "counter"], question: ["yes", "no", "counter"], unclear: []
  };
  for (const [intent, against] of Object.entries(opposed)) {
    for (const signal of ["yes", "maybe", "no", "question", "counter"]) {
      assert.deepEqual(opposingSignals(intent, [signal]), against.includes(signal) ? [signal] : [], `${intent} vs ${signal}`);
    }
  }
});

test("a person's own mark is trusted as-is", () => {
  const logged = campaign({ stored: "decline", confidence: null, setByPerson: true, text: "You're booked" });
  assert.deepEqual([logged.reader, logged.confidence, logged.route], ["person", 1, "suggest"]);
  assert.equal(logged.reasons[0], "A person marked it as a no.");
  const patched = campaign({ stored: "needs_info", confidence: null });
  assert.equal(patched.reader, "person", "an intent with no confidence was set by a person");
});

test("routing a triage item: owner-routed replies, unclear ones included, lose the prepared answer and say why", () => {
  const base = { state: "needs_you", category: "offer", nextStep: "Check the offer terms and decide.", canPrepareReply: true };
  const owner = routeTriageItem(base, campaign({ stored: "offer", confidence: 0.3 }));
  assert.equal(owner.canPrepareReply, false);
  assert.equal(owner.route, "owner");
  assert.match(owner.nextStep, /^Not sure enough to suggest a step\. Read as a counter or offer at 30% confidence\. .* Read it yourself and decide\.$/);
  assert.deepEqual(bookingCopyLintViolations(owner.nextStep), []);
  const sure = routeTriageItem(base, campaign({ stored: "offer", confidence: 0.9 }));
  assert.deepEqual([sure.canPrepareReply, sure.nextStep], [true, base.nextStep]);
  const unclear = routeTriageItem({ ...base, category: "unknown", nextStep: "Read it and decide what it is." }, campaign({ stored: "unknown" }));
  assert.deepEqual([unclear.canPrepareReply, unclear.route], [false, "owner"], "an unclear reply gets no suggested answer");
  assert.match(unclear.nextStep, /^Not sure enough to suggest a step\. .*It is unclear, so it goes to you to read; no answer is suggested\. Read it yourself and decide\.$/);
  assert.deepEqual(bookingCopyLintViolations(unclear.nextStep), []);
  const handled = routeTriageItem({ ...base, state: "handled", canPrepareReply: false }, campaign({ confidence: 0.1 }));
  assert.equal(handled.nextStep, base.nextStep, "handled replies are left alone");
});

test("same inputs, same read; word signals are plain patterns", () => {
  const input = { source: "campaign", stored: "offer", confidence: 0.7, setByPerson: false, text: "Our budget is $250. Does that work?" };
  assert.deepEqual(readReplyIntent(input), readReplyIntent({ ...input }));
  assert.deepEqual(readReplyIntent(input).inputs, input);
  assert.deepEqual(wordSignals("Our budget is $250. Does that work?"), ["counter", "question"]);
  assert.deepEqual(wordSignals(""), []);
});
