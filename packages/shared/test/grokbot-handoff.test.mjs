import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { buildGrokBotBriefing, grokBotSuggestions, grokBotResultSchema, grokBotResultEntrySchema, GROKBOT_GUARDRAILS, bookingCopyLintViolations } =
  await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const base = { kind: "call", summary: "Ask about spring dates", bandName: "Example Band",
  venue: { name: "Example Hall", city: "Example City", tier: "warm", lastContactedOn: "2026-10-01", showsPlayed: 2 },
  booking: null, bandFacts: ["Fee floor: $300.00", "Set length: 90 minutes"] };

test("the briefing states the goal, the band's facts, questions and fixed guardrails", () => {
  const briefing = buildGrokBotBriefing(base);
  assert.equal(briefing.goal, "Call the venue and find out how they book shows and whether they have open dates.");
  assert.deepEqual(briefing.facts, ["Band: Example Band", "Venue: Example Hall, Example City", "Relationship: warm", "Last contacted: 2026-10-01", "Shows played there: 2", "Fee floor: $300.00", "Set length: 90 minutes"]);
  assert.equal(briefing.questions.length, 4);
  assert.deepEqual(briefing.guardrails, [...GROKBOT_GUARDRAILS]);
  assert.match(briefing.text, /^Goal: Call the venue[\s\S]*\nContext: Ask about spring dates\n\nFacts\n- Band: Example Band[\s\S]*\nRules\n- Do not agree to dates, fees or terms/);
  const research = buildGrokBotBriefing({ ...base, kind: "other", venue: null, booking: { title: "Example night", stage: "offer", targetDate: "2027-03-05" }, bandFacts: [] });
  assert.deepEqual(research.facts, ["Band: Example Band", "Booking: Example night (offer, 2027-03-05)"]);
  assert.equal(research.text.includes("Questions"), false);
  assert.deepEqual(bookingCopyLintViolations(briefing.text), []);
});

test("results are strict records: no recipients or send instructions", () => {
  const ok = { outcome: "reached", summary: "Open in April", facts: [{ label: "Pay", value: "Door split" }], nextSteps: ["Pitch April dates"] };
  assert.equal(grokBotResultSchema.safeParse(ok).success, true);
  assert.deepEqual(grokBotResultSchema.parse({ outcome: "no_answer", summary: "Rang out" }), { outcome: "no_answer", summary: "Rang out", facts: [], nextSteps: [] });
  assert.equal(grokBotResultSchema.safeParse({ ...ok, to: "x@example.com" }).success, false);
  assert.equal(grokBotResultSchema.safeParse({ ...ok, send: true }).success, false);
  assert.equal(grokBotResultSchema.safeParse({ ...ok, outcome: "booked" }).success, false);
  assert.equal(grokBotResultSchema.safeParse({ ...ok, followUpTask: true }).success, false, "only the in-app form takes followUpTask");
  assert.equal(grokBotResultEntrySchema.safeParse({ ...ok, followUpTask: true }).success, true);
  assert.equal(grokBotResultSchema.safeParse({ ...ok, facts: Array.from({ length: 21 }, () => ({ label: "a", value: "b" })) }).success, false);
});

test("suggestions skip DNC, email venues and open handoffs, and put offers first", () => {
  const v = (id, patch) => ({ id, name: `Example ${id}`, doNotContact: false, hasEmail: false, hasPhone: false, hasWebsite: false, openHandoff: false, ...patch });
  const rows = grokBotSuggestions(
    [v("phone", { hasPhone: true }), v("email", { hasEmail: true, hasPhone: true }), v("dnc", { hasPhone: true, doNotContact: true }),
      v("blank", {}), v("site", { hasWebsite: true }), v("open", { hasPhone: true, openHandoff: true })],
    [{ id: "o1", title: "Example night", venueName: "Example Hall", doNotContact: false, openHandoff: false },
      { id: "o2", title: "Closed night", venueName: null, doNotContact: true, openHandoff: false }]
  );
  assert.deepEqual(rows.map((row) => [row.kind, row.venueId ?? row.opportunityId]), [["negotiate", "o1"], ["call", "phone"], ["research", "blank"]]);
  assert.match(rows[0].summary, /Weigh the offer "Example night" from Example Hall/);
  const many = grokBotSuggestions(Array.from({ length: 15 }, (_, index) => v(`p${String(index).padStart(2, "0")}`, { hasPhone: true })), []);
  assert.equal(many.length, 10);
});

const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("call plans carry dates, the fee floor, the ask and a fallback; research gets none", () => {
  const plan = shared.grokBotPlan({ kind: "call", bandName: "Example Band", dates: ["2026-12-13", "2026-12-12", "2026-12-12"], feeFloor: "$300.00" });
  assert.deepEqual(plan, {
    ask: "Ask whether they have an opening for Example Band on Sat Dec 12, Sun Dec 13, and what it pays.",
    dates: ["Sat Dec 12", "Sun Dec 13"],
    fee: "At least $300.00. Bring any offer back; do not agree to it.",
    fallback: "If none of these work, ask for their next open dates and the best way to send a booking request."
  });
  const chase = shared.grokBotPlan({ kind: "reply_chase", bandName: "Example Band", dates: [], feeFloor: null, ask: "  ", fallback: "Ask who to email." });
  assert.match(chase.ask, /got Example Band's note[\s\S]*in the next few weeks\.$/);
  assert.equal(chase.fee, "No floor set. Ask what they usually pay and bring it back.");
  assert.equal(chase.fallback, "Ask who to email.");
  assert.equal(shared.grokBotPlan({ kind: "call", bandName: "B", dates: Array.from({ length: 9 }, (_, i) => `2027-01-1${i}`), feeFloor: null }).dates.length, shared.GROKBOT_MAX_TARGET_DATES);
  for (const kind of ["research", "other"]) assert.equal(shared.grokBotPlan({ kind, bandName: "B", dates: [], feeFloor: null }), null);

  const briefing = buildGrokBotBriefing({ ...base, plan });
  assert.deepEqual(briefing.plan, plan);
  assert.match(briefing.text, /\n\nPlan\n- Ask: Ask whether[^\n]+\n- Dates: Sat Dec 12, Sun Dec 13\n- Fee: At least \$300\.00[^\n]+\n- If not: [^\n]+\n\nQuestions\n/);
  assert.equal(buildGrokBotBriefing(base).plan, null);
  assert.ok(GROKBOT_GUARDRAILS.some((rule) => /If anyone asks whether you are an AI, say yes plainly\. Never claim to be a person or a band member\./.test(rule)));
  assert.deepEqual(bookingCopyLintViolations(briefing.text), []);
  assert.deepEqual([...shared.GROKBOT_CONTACT_KINDS].sort(), ["call", "negotiate", "reply_chase"]);
});

test("a booking outcome is structured, and results never hold phone numbers or emails", () => {
  const ok = { outcome: "reached", summary: "Talked to the buyer", booking: { reached: true, contactRole: "Talent buyer", interest: "yes", datesOffered: ["2026-12-12"], offerTerms: "$300 guarantee", followUpOn: "2026-12-07", followUpNote: "Send the press kit" } };
  assert.equal(grokBotResultSchema.safeParse(ok).success, true);
  assert.deepEqual(grokBotResultSchema.parse({ outcome: "no_answer", summary: "Rang out", booking: { reached: false } }).booking, { reached: false, interest: "unknown", datesOffered: [] });
  for (const bad of [
    { ...ok, booking: { ...ok.booking, datesOffered: ["2026-02-30"] } },
    { ...ok, booking: { ...ok.booking, followUpOn: "next week" } },
    { ...ok, booking: { ...ok.booking, interest: "booked" } },
    { ...ok, booking: { ...ok.booking, phone: "x" } },
    { ...ok, summary: "Call back at (405) 555-0100" },
    { ...ok, summary: "Call back at +1 405 555 0100" },
    { ...ok, facts: [{ label: "Email", value: "buyer@example.com" }] },
    { ...ok, booking: { ...ok.booking, offerTerms: "text 4055550100" } },
    { ...ok, nextSteps: ["Email buyer@example.com"] }
  ]) {
    assert.equal(grokBotResultSchema.safeParse(bad).success, false, JSON.stringify(bad));
    assert.equal(grokBotResultEntrySchema.safeParse(bad).success, false);
  }
  assert.equal(grokBotResultSchema.safeParse({ ...ok, summary: "Open 2026-12-12; $1,500 guarantee for 250 cap" }).success, true, "dates and money are not phone numbers");
  assert.equal(shared.grokBotResultHasContactDetails({ a: [{ b: "c@d.io" }] }), true);
});

test("pitches with no answer and a phone are chased; DNC and handed-off venues never", () => {
  const v = (id, patch) => ({ id, name: `Example ${id}`, doNotContact: false, hasEmail: true, hasPhone: true, hasWebsite: true, openHandoff: false, unansweredPitch: true, ...patch });
  const out = grokBotSuggestions([v("b"), v("a"), v("dnc", { doNotContact: true }), v("open", { openHandoff: true }), v("nophone", { hasPhone: false }), v("answered", { unansweredPitch: false }), v("call", { hasEmail: false, unansweredPitch: false })], []);
  assert.deepEqual(out.map((item) => [item.kind, item.venueId]), [["call", "call"], ["reply_chase", "a"], ["reply_chase", "b"]]);
  assert.match(out[1].summary, /Check in with Example a about the pitch they have not answered\./);
  assert.deepEqual(bookingCopyLintViolations(out.map((item) => item.summary).join("\n")), []);
});
