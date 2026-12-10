import test from "node:test";
import assert from "node:assert/strict";
import { buildMusicEvent, buildMusicGroup, enrichMusicEvent, formatJsonLd } from "../dist/index.js";

const band = { name: "Example Band", genres: ["Indie pop"] };
const gig = {
  title: "Friday Night Music",
  type: "gig",
  status: "confirmed",
  startsAt: "2030-06-16T00:30:00.000Z",
  endsAt: "2030-06-16T03:30:00.000Z",
  timezone: "America/Chicago",
  venue: { name: "Example Hall", addressLine: "100 Example Way", city: "Example City", region: "TX", country: "US" }
};

test("MusicEvent supplies Google's required fields and the venue-local offset", () => {
  const event = buildMusicEvent(gig, band);
  assert.equal(event["@context"], "https://schema.org");
  assert.equal(event["@type"], "MusicEvent");
  assert.equal(event.name, "Friday Night Music");
  assert.deepEqual(event.location, {
    "@type": "Place",
    name: "Example Hall",
    address: { "@type": "PostalAddress", streetAddress: "100 Example Way", addressLocality: "Example City", addressRegion: "TX", addressCountry: "US" }
  });
  assert.equal(event.startDate, "2030-06-15T19:30:00-05:00");
  assert.equal(event.endDate, "2030-06-15T22:30:00-05:00");
  assert.equal(event.eventStatus, "https://schema.org/EventScheduled");
  assert.equal(event.eventAttendanceMode, "https://schema.org/OfflineEventAttendanceMode");
  assert.deepEqual(event.performer, { "@type": "MusicGroup", name: "Example Band", genre: ["Indie pop"] });
  assert.equal(event.organizer, undefined);
  assert.equal(event.offers, undefined);
});

test("cancellation keeps the original instant and correctly handles the fall overlap", () => {
  for (const [hour, offset] of [["06", "-05:00"], ["07", "-06:00"]]) {
    const event = buildMusicEvent({ ...gig, status: "cancelled", startsAt: `2030-11-03T${hour}:30:00Z`, endsAt: null }, band);
    assert.equal(event.startDate, `2030-11-03T01:30:00${offset}`);
    assert.equal(event.eventStatus, "https://schema.org/EventCancelled");
  }
});

test("drafts, holds and incomplete required facts fail closed", () => {
  for (const update of [
    { status: "hold" }, { status: "draft" }, { type: "rehearsal" }, { title: " " },
    { venue: null }, { venue: { ...gig.venue, addressLine: "" } }, { startsAt: null },
    { timezone: "Unknown/Zone" }, { timezone: null }, { startsAt: "2030-06-15T19:30:00" }
  ]) assert.throws(() => buildMusicEvent({ ...gig, ...update }, band));
});

test("a recorded offsite location never inherits a different venue's street", () => {
  assert.throws(() => buildMusicEvent({ ...gig, locationName: "Example Park" }, band), /address/i);
  const event = buildMusicEvent({ ...gig, locationName: "Example Park", address: "200 Test St, Test City, TX" }, band);
  assert.deepEqual(event.location, { "@type": "Place", name: "Example Park", address: {
    "@type": "PostalAddress", streetAddress: "200 Test St, Test City, TX"
  } });
});

test("public organizer and admission offer use only supplied details", () => {
  const event = enrichMusicEvent(buildMusicEvent(gig, band), {
    organizerName: "Example Presents",
    organizerUrl: "https://example.test/",
    ticketUrl: "https://example.test/tickets",
    price: "0",
    currency: "usd"
  });
  assert.deepEqual(event.organizer, { "@type": "Organization", name: "Example Presents", url: "https://example.test/" });
  assert.deepEqual(event.offers, { "@type": "Offer", url: "https://example.test/tickets", price: 0, priceCurrency: "USD" });
  assert.throws(() => enrichMusicEvent(event, { ticketUrl: "javascript:bad" }));
  assert.throws(() => enrichMusicEvent(event, { price: "20" }));
  const freeAtDoor = enrichMusicEvent(buildMusicEvent(gig, band), { price: "0", currency: "USD" });
  assert.deepEqual(freeAtDoor.offers, { "@type": "Offer", price: 0, priceCurrency: "USD" });
});

test("MusicGroup is standalone and snippets are safe to paste into a script tag", () => {
  const group = buildMusicGroup({ ...band, name: "Example </script><script>Band" });
  assert.equal(group["@context"], "https://schema.org");
  assert.equal(group["@type"], "MusicGroup");
  const json = formatJsonLd(group);
  assert.ok(!json.includes("<"));
  assert.deepEqual(JSON.parse(json), group);
});
