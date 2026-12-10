import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { buildAdvancePacket, paymentReminderSpecs, formatMinorAmount } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const blankEvent = {
  title: "Example Night", startsAt: null, locationName: null, address: null, loadInAt: null, soundcheckAt: null, doorsAt: null, setAt: null,
  curfewAt: null, parkingNotes: null, productionNotes: null, hospitalityNotes: null, guestListNotes: null, travelNotes: null,
  stagePlotUrl: null, inputListUrl: null, techRiderUrl: null, hospitalityRiderUrl: null
};
const deal = { currency: "USD", feeMinor: 80000, depositMinor: 20000, depositDueAt: "2026-12-10T18:00:00.000Z", balanceDueAt: "2026-12-20T03:00:00.000Z", cancellationTerms: "50% inside 14 days" };
const full = {
  bandName: "Example Band", zone: "America/Chicago",
  event: { ...blankEvent, startsAt: "2026-12-20T02:00:00.000Z", address: "1 Example St", loadInAt: "2026-12-19T23:00:00.000Z",
    soundcheckAt: "2026-12-20T00:00:00.000Z", doorsAt: "2026-12-20T01:00:00.000Z", setAt: "2026-12-20T02:00:00.000Z", curfewAt: "2026-12-20T05:00:00.000Z",
    parkingNotes: "Alley behind the room", hospitalityNotes: "Water", guestListNotes: "Two guests", productionNotes: "House PA and drum kit", stagePlotUrl: "https://example.com/plot" },
  venue: { name: "Example Hall", city: "Example City" },
  deal,
  contacts: [{ fullName: "Example Sound", role: "Sound" }, { fullName: "Example Booker", role: "Booker" }],
  setLengthMinutes: 90, backlineNotes: "We bring guitars and a bass rig",
  settlementContact: "Example Booker", merchSplit: "Band keeps sales", paymentTerms: "Cash at load-out"
};

test("a full show builds every section in the band's zone, with contacts by role and nothing to confirm", () => {
  const packet = buildAdvancePacket(full);
  assert.equal(packet.title, "Advance: Example Night");
  assert.deepEqual(packet.sections.map((section) => section.key), ["show", "schedule", "backline", "hospitality", "money", "contacts"]);
  const lines = Object.fromEntries(packet.sections.map((section) => [section.key, section.lines]));
  assert.deepEqual(lines.show, ["Band: Example Band", "Date: Sat, Dec 19, 2026", "Venue: Example Hall, Example City", "Address: 1 Example St", "Set length: 90 minutes"]);
  assert.deepEqual(lines.schedule, ["Load-in: 5:00 PM", "Soundcheck: 6:00 PM", "Doors: 7:00 PM", "Set: 8:00 PM", "Curfew: 11:00 PM", "Parking: Alley behind the room"]);
  assert.deepEqual(lines.backline, ["Our backline: We bring guitars and a bass rig", "Production: House PA and drum kit", "Stage plot: https://example.com/plot"]);
  assert.deepEqual(lines.money, ["Fee: $800.00", "Deposit: $200.00, due Thu, Dec 10, 2026", "Balance: $600.00, due Sat, Dec 19, 2026", "Cancellation: 50% inside 14 days", "Pay terms: Cash at load-out", "Merch split: Band keeps sales", "Settlement contact: Example Booker"]);
  assert.deepEqual(lines.contacts, ["Booker: Example Booker", "Sound: Example Sound"]);
  assert.deepEqual(lines.hospitality, ["Hospitality: Water", "Guest list: Two guests"]);
  assert.deepEqual(packet.missing, []);
  assert.deepEqual(packet.venueQuestions, []);
  assert.match(packet.text, /^Advance: Example Night\n\nShow\n- Band: Example Band/);
  assert.equal(packet.text.includes("Still to confirm"), false);
});

test("missing facts become questions, never guesses", () => {
  const packet = buildAdvancePacket({ ...full, event: blankEvent, venue: null, deal: null, contacts: [], setLengthMinutes: null, backlineNotes: null, merchSplit: null, settlementContact: null, paymentTerms: null });
  assert.deepEqual(packet.missing, [
    "What is the show date?", "Which venue is it?", "What is the address for load-in?", "How long is our set?",
    "What time is load-in?", "What time is soundcheck?", "What time are doors?", "What time do we play?", "Is there a curfew?",
    "Where do we park and unload?", "What sound and backline does the venue provide?",
    "What hospitality is available?", "How many guest list spots are available?",
    "No accepted deal is linked to this show; confirm the fee and payment terms.", "Review the merch split with the owner.",
    "Record a settlement contact before show day.", "Who is our day-of contact at the venue?"
  ]);
  assert.deepEqual(packet.sections.map((section) => section.key), ["show"]);
  assert.ok(packet.venueQuestions.includes("What time is soundcheck?"));
  assert.doesNotMatch(packet.venueQuestions.join(" "), /fee|payment|merch split|settlement/i);
  assert.match(packet.text, /Still to confirm\n- What is the show date\?/);
});

test("contacts carry names and roles only", () => {
  const packet = buildAdvancePacket({ ...full, contacts: [{ fullName: "Example Booker", role: null, email: "booker@example.com", phone: "555" }] });
  assert.deepEqual(packet.sections.find((section) => section.key === "contacts").lines, ["Contact: Example Booker"]);
  assert.equal(packet.text.includes("booker@example.com"), false);
});

test("payment reminders follow the deal dates and skip what is not set", () => {
  const { specs, skipped } = paymentReminderSpecs("Example Night", "America/Chicago", deal);
  assert.deepEqual(specs, [
    { kind: "deposit", dueAt: deal.depositDueAt, title: "Check the deposit arrived: $200.00 due Thu, Dec 10, 2026 (Example Night)" },
    { kind: "balance", dueAt: deal.balanceDueAt, title: "Check the balance arrived: $600.00 due Sat, Dec 19, 2026 (Example Night)" }
  ]);
  assert.deepEqual(skipped, []);
  assert.deepEqual(paymentReminderSpecs("X", "UTC", { ...deal, depositDueAt: null, balanceDueAt: null }).skipped, ["The deposit has no due date.", "The balance has no due date."]);
  assert.deepEqual(paymentReminderSpecs("X", "UTC", { ...deal, depositMinor: null, depositDueAt: null }).skipped, ["No deposit is set."]);
  assert.deepEqual(paymentReminderSpecs("X", "UTC", null), { specs: [], skipped: ["No accepted deal is linked to this show."] });
  assert.equal(formatMinorAmount(123456, "eur"), "€1,234.56");
});
