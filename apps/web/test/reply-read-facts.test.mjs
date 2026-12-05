import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { ReplyReadFacts, replyDayLabel, replyMoneyLabel } = loadWebModule("../src/app/(app)/booking-inbox/reply-read-facts.tsx", {
  imports: { "react/jsx-runtime": undefined }
});

function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object") return node;
  if (typeof node.type === "function") return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
}
function words(node) {
  if (Array.isArray(node)) return node.map(words).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  return words(node.props?.children);
}
const render = (reply) => words(expand(ReplyReadFacts({ reply, id: "r1" })));

test("a rules read shows who read it, the facts, the questions and why", () => {
  const all = render({
    analysisMode: "rules", intent: "needs_info", summary: "Asked about pay, draw or tech.", confidence: 0.8,
    questions: ["What kind of draw do you bring?"], evidence: ["Asks about pay, draw or tech.", "Signed by Dana."]
  });
  assert.match(all, /Read by StoryBoard's rules/);
  assert.match(all, /How sure: 80%/);
  assert.match(all, /They asked \(1\)/);
  assert.match(all, /What kind of draw do you bring\?/);
  assert.match(all, /Why it was read this way/);
  assert.match(all, /Signed by Dana\./);
  assert.doesNotMatch(all, /Proposed hold/);
});

test("an offered date lays out the hold with what is still missing, and holds nothing", () => {
  const all = render({
    analysisMode: "rules", intent: "offer", summary: "Made an offer.", confidence: 0.85,
    proposedDate: "2027-01-23T12:00:00.000Z", proposedFeeMinor: 25000, proposedCurrency: "USD", contactName: "Dana Example"
  });
  assert.match(all, /Date Saturday, January 23, 2027/);
  assert.match(all, /Money \$250/);
  assert.match(all, /Proposed hold: Saturday, January 23, 2027/);
  assert.match(all, /Pay: \$250/);
  assert.match(all, /Load-in: not named yet; ask them/);
  assert.match(all, /Contact: Dana Example/);
  assert.match(all, /Nothing is held yet/);
  const door = render({ analysisMode: "rules", intent: "interested", summary: "Offered a date.", proposedDate: "2027-01-15T12:00:00.000Z", materialConditions: "70/30 door split" });
  assert.match(door, /Pay: door deal, see above/);
  assert.match(door, /Contact: the person who replied/);
});

test("model and hand-logged reads keep their own labels; low confidence says to read it; nothing read shows nothing", () => {
  assert.match(render({ analysisMode: "openai", summary: "A summary.", confidence: 0.9 }), /AI summary/);
  const logged = render({ analysisMode: "logged", summary: "Logged.", confidence: 1 });
  assert.match(logged, /Logged by hand/);
  assert.doesNotMatch(logged, /How sure/);
  assert.match(render({ analysisMode: "rules", summary: "Unclear.", confidence: 0.25 }), /Below the line, so read it yourself/);
  assert.equal(ReplyReadFacts({ reply: { summary: null }, id: "r2" }), null);
  // Bad stored shapes never throw.
  assert.doesNotMatch(render({ analysisMode: "rules", summary: "Ok.", questions: "not a list", evidence: [1, null, ""] }), /They asked|Why it was read/);
});

test("labels read the stored day in UTC and money in plain dollars", () => {
  assert.equal(replyDayLabel("2027-01-15T12:00:00.000Z"), "Friday, January 15, 2027");
  assert.equal(replyDayLabel("nonsense"), null);
  assert.equal(replyMoneyLabel(30050, "usd"), "$300.50");
  assert.equal(replyMoneyLabel(20000, "CAD"), "200 CAD");
  assert.equal(replyMoneyLabel(null, "USD"), null);
});
