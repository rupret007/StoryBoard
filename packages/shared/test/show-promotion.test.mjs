import test from "node:test";
import assert from "node:assert/strict";
import { buildShowPromotion, showPromotionTaskKey, showPromotionWindow } from "../dist/index.js";

const gig = {
  type: "gig",
  status: "confirmed",
  title: "Example Summer Series",
  startsAt: "2030-06-16T00:30:00Z",
  doorsAt: "2030-06-15T23:30:00Z",
  timezone: "America/Chicago",
  bandName: "Example Duo",
  voice: "stalemate",
  venue: { name: "Example Hall", addressLine: "100 Example Way", city: "Example City", region: "TX", country: "US" }
};

test("the checklist dates are based on the venue's calendar day", () => {
  const kit = buildShowPromotion(gig);
  assert.deepEqual(kit.steps.map(({ key, dueOn }) => [key, dueOn]), [
    ["announce", "2030-05-21"], ["remind", "2030-06-10"], ["day-of", "2030-06-15"], ["thank", "2030-06-16"]
  ]);
  assert.equal(showPromotionTaskKey("example-gig", "announce"), "show_promotion_v1:example-gig:announce");
});

test("the announcement reuses social voice and includes a bounded X draft and fan email", () => {
  const kit = buildShowPromotion(gig, { ticketUrl: "https://example.test/tickets" });
  const announce = kit.steps[0].drafts;
  assert.match(announce.instagram, /#stalemate/);
  assert.match(announce.facebook, /https:\/\/example.test\/tickets/);
  assert.match(announce.x, /Example Hall/);
  assert.ok(announce.x.length <= 280);
  assert.match(announce.email, /^Subject: /);
  assert.ok(!JSON.stringify(kit).match(/\b(?:covers|originals)\b/i));
});

test("listing values keep local show time separate from doors and call out unrecorded facts", () => {
  const kit = buildShowPromotion(gig);
  const fields = Object.fromEntries(kit.listings.bandsintown.map(({ label, value }) => [label, value]));
  assert.deepEqual([fields["Start Date"], fields["Start Time"]], ["2030-06-15", "19:30"]);
  assert.equal(fields["Ticket Link"], null);
  assert.equal(fields.City, "Example City");
  const songkick = Object.fromEntries(kit.listings.songkick.map(({ label, value }) => [label, value]));
  assert.equal(songkick.Country, "US");
  assert.equal(songkick["Doors time"], "2030-06-15 18:30");
  assert.equal(songkick.Headliner, null);
  assert.equal(songkick.Artist, "Example Duo");
});

test("the kit requires a recorded local start for a booked gig", () => {
  for (const missing of [{ status: "hold" }, { status: "cancelled" }, { type: "rehearsal" }, { timezone: null }, { startsAt: null }, { venue: null }]) {
    assert.throws(() => buildShowPromotion({ ...gig, ...missing }));
  }
});

test("a new location does not pick up address details from a different venue", () => {
  const kit = buildShowPromotion({ ...gig, locationName: "Example Park" });
  assert.equal(kit.listings.bandsintown.find(({ label }) => label === "Venue").value, "Example Park");
  assert.deepEqual(kit.listings.bandsintown.find(({ label }) => label === "City"), { label: "City", value: null, required: true });
});

test("the first useful step follows the venue calendar and a thank-you requires a completed gig", () => {
  const kit = buildShowPromotion(gig);
  const remaining = (value, completed = false) =>
    showPromotionWindow(kit, new Date(gig.startsAt), completed, new Date(value)).remaining;
  assert.deepEqual(remaining("2030-05-16T17:00Z"), ["announce", "remind", "day-of", "thank"]);
  assert.equal(remaining("2030-06-10T04:59Z")[0], "announce");
  assert.deepEqual(remaining("2030-06-10T05:00Z"), ["remind", "day-of", "thank"]);
  assert.deepEqual(remaining("2030-06-12T17:00Z"), ["remind", "day-of", "thank"]);
  assert.deepEqual(remaining("2030-06-16T00:29Z"), ["day-of", "thank"]);
  assert.deepEqual(remaining(gig.startsAt), []);
  assert.deepEqual(remaining("2030-06-17T05:00Z"), []);
  assert.deepEqual(remaining("2030-06-17T05:00Z", true), ["thank"]);
  assert.deepEqual(remaining("2030-06-12T17:00Z", true), []);
});

test("a day-of draft does not assume the reader is coming", () => {
  const kit = buildShowPromotion(gig);
  const dayOf = kit.steps.find((step) => step.key === "day-of");
  for (const text of Object.values(dayOf.drafts)) {
    assert.doesNotMatch(text, /See you|coming out|attended|everyone who/i);
  }
  assert.match(dayOf.drafts.email, /The show is today/);
});

test("a thank-you draft thanks the venue without inventing attendance", () => {
  const kit = buildShowPromotion(gig);
  const thank = kit.steps.find((step) => step.key === "thank");
  assert.equal(thank.title, "Thank the venue");
  assert.equal(thank.note.includes("Do not claim attendance unless it is recorded."), true);
  for (const text of Object.values(thank.drafts)) {
    assert.match(text, /Example Hall/);
    assert.doesNotMatch(text, /came out|attended|everyone who|in the room/i);
  }
});
