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
