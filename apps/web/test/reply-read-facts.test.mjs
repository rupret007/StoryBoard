import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { ReplyReadFacts, replyDayLabel, replyHoldExpiresOn, replyMoneyLabel, replyOfferedDates } = loadWebModule("../src/app/(app)/booking-inbox/reply-read-facts.tsx", {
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
const render = (reply, props = {}) => words(expand(ReplyReadFacts({ reply, id: "r1", ...props })));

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

test("a hold expiry a week out uses the Central day at 7 PM Central, not the next UTC day", () => {
  const sevenPmCentral = new Date("2026-12-13T01:00:00.000Z");
  assert.equal(replyHoldExpiresOn("2026-12-20", undefined, sevenPmCentral, "America/Chicago"), "2026-12-19");
  assert.equal(replyHoldExpiresOn("2026-12-20", undefined, sevenPmCentral, null), "2026-12-19");
  assert.equal(replyHoldExpiresOn("2026-12-20", undefined, sevenPmCentral, "UTC"), "2026-12-20");
  assert.equal(replyHoldExpiresOn("2026-12-18", "2026-12-15", sevenPmCentral, "America/Chicago"), "2026-12-15");
});

test("labels read the stored day in UTC and money in plain dollars", () => {
  assert.equal(replyDayLabel("2027-01-15T12:00:00.000Z"), "Friday, January 15, 2027");
  assert.equal(replyDayLabel("nonsense"), null);
  assert.equal(replyMoneyLabel(30050, "usd"), "$300.50");
  assert.equal(replyMoneyLabel(20000, "CAD"), "200 CAD");
  assert.equal(replyMoneyLabel(null, "USD"), null);
});

test("replyOfferedDates prefers the stored list and falls back to the single proposedDate; bad shapes drop out", () => {
  const dates = (reply) => [...replyOfferedDates(reply)];
  assert.deepEqual(dates({ proposedDates: ["2027-01-15", "2027-01-15", "2027-01-22"], proposedDate: "2027-01-15T12:00:00.000Z" }), ["2027-01-15", "2027-01-22"]);
  assert.deepEqual(dates({ proposedDates: null, proposedDate: "2027-01-15T12:00:00.000Z" }), ["2027-01-15"]);
  assert.deepEqual(dates({ proposedDates: ["not-a-date", 42, "2027-01-22"], proposedDate: null }), ["2027-01-22"]);
  assert.deepEqual(dates({ proposedDates: null, proposedDate: null }), []);
});

test("every offered date gets a Hold button when the reply has a linked booking and the viewer can mutate", () => {
  const onHold = (...args) => calls.push(args);
  const calls = [];
  // holdExpiresOn is passed explicitly so the expiry does not shift with today's date.
  const held = { canHold: true, onHold, busy: null, holdExpiresOn: "2027-01-10" };
  const reply = {
    analysisMode: "rules", intent: "offer", summary: "Offered dates.",
    proposedDates: ["2027-01-15", "2027-01-22", "2027-02-05"],
    proposedDate: "2027-01-15T12:00:00.000Z"
  };
  const all = render(reply, held);
  assert.match(all, /Dates Friday, January 15, 2027; Friday, January 22, 2027; Friday, February 5, 2027/);
  assert.match(all, /Proposed holds, one per offered date/);
  assert.match(all, /Hold Friday, January 15, 2027/);
  assert.match(all, /Hold Friday, January 22, 2027/);
  assert.match(all, /Hold Friday, February 5, 2027/);
  assert.doesNotMatch(all, /Nothing is held yet\./);

  // Without a linked opportunity (canHold false) the "Nothing is held yet" guidance stays.
  const guarded = render({
    analysisMode: "rules", intent: "offer", summary: "Offered dates.",
    proposedDates: ["2027-01-15", "2027-01-22"]
  });
  assert.match(guarded, /Nothing is held yet\./);
  assert.doesNotMatch(guarded, /Hold Friday, January 15, 2027/);

  // Clicking the second date offers 2027-01-22 and the passed-in expiry.
  const tree = expand(ReplyReadFacts({ reply, id: "r4", ...held }));
  const buttons = collectButtons(tree);
  assert.equal(buttons.length, 3);
  buttons[1].props.onClick();
  assert.deepEqual(calls, [["2027-01-22", "2027-01-10"]]);
});

function collectButtons(node, out = []) {
  if (Array.isArray(node)) { for (const item of node) collectButtons(item, out); return out; }
  if (!node || typeof node !== "object") return out;
  if (node.type === "button") out.push(node);
  collectButtons(node.props?.children, out);
  return out;
}
