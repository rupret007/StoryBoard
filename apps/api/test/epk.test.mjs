import assert from "node:assert/strict";
import test from "node:test";
import shared from "@storyboard/shared";

const { buildEpk, formatEpkText } = shared;
const bookingProfile = {
  homeCity: " Test City ", homeRegion: "Test Region", homeCountry: null,
  genres: [" Rock ", " ", "Pop"], targetCapacityMin: 50, targetCapacityMax: 150,
  bookingPitch: " Test Band plays original music. ",
  pressKitUrl: " https://example.com/press ", liveVideoUrl: "https://example.com/live"
};

test("the EPK projects saved booking details and active names and roles into the preview and text", () => {
  const epk = buildEpk({
    name: " Test Band ", bookingProfile,
    bandMembers: [
      { name: " Test Performer ", roles: [" Vocals ", "", "Guitar"], active: true, notes: "Example note" },
      { name: "Example Performer", roles: [], active: true },
      { name: "Inactive Performer", roles: ["Drums"], active: false }
    ]
  });
  assert.deepEqual(epk, {
    bandName: "Test Band",
    bookingPitch: "Test Band plays original music.",
    genres: ["Rock", "Pop"],
    homeMarket: "Test City, Test Region",
    capacityRange: { min: 50, max: 150 },
    members: [{ name: "Test Performer", roles: ["Vocals", "Guitar"] }, { name: "Example Performer", roles: [] }],
    links: { pressKitUrl: "https://example.com/press", liveVideoUrl: "https://example.com/live" },
    completeness: []
  });
  assert.equal(formatEpkText(epk), [
    "Test Band", "", "Test Band plays original music.", "",
    "Home market: Test City, Test Region", "Genres: Rock, Pop", "Target venue capacity: 50–150", "",
    "Lineup", "Test Performer — Vocals, Guitar", "Example Performer", "",
    "Press kit: https://example.com/press", "Live video: https://example.com/live"
  ].join("\n"));
});

test("a band without a profile gets actionable hints and a name-only text export", () => {
  const epk = buildEpk({ name: "Test Band", bookingProfile: null, bandMembers: [] });
  assert.deepEqual(epk.completeness.map(({ section }) => section), [
    "booking_pitch", "genres", "home_market", "capacity_range", "lineup", "links"
  ]);
  assert.ok(epk.completeness.every(({ hint, href }) => hint.length && href === "/band"));
  assert.equal(formatEpkText(epk), "Test Band");
});

test("partial legacy data keeps usable details and omits unsafe media links", () => {
  const epk = buildEpk({
    name: "Test Band",
    bookingProfile: { ...bookingProfile, targetCapacityMax: null, pressKitUrl: "javascript:void(0)" },
    bandMembers: [{ name: "Test Performer", roles: [], active: false }]
  });
  assert.equal(epk.capacityRange, null);
  assert.deepEqual(epk.links, { pressKitUrl: null, liveVideoUrl: "https://example.com/live" });
  assert.deepEqual(epk.completeness.map(({ section }) => section), ["capacity_range", "lineup"]);
  assert.match(formatEpkText(epk), /Live video: https:\/\/example\.com\/live$/);
  assert.doesNotMatch(formatEpkText(epk), /Press kit:|javascript:|capacity|Lineup|\/band/);
});
