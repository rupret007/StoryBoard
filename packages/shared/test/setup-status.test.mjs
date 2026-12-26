import assert from "node:assert/strict";
import test from "node:test";
import { applyFirstRunPressKitReview, asksWhatFirst, buildFirstRunChecklist, firstRunChoices } from "../dist/setup-status.js";

const freshBand = {
  artistId: "test-band", bandName: "Test Band", bookingProfile: null,
  bookingPreferences: null, hasVenueOrLead: false, hasPitchTemplate: false, hasDraftCampaign: false,
  hasShow: false, hasShowAhead: false, hasPost: false
};
const introduction = { ...freshBand, bookingProfile: { genres: [], bookingPitch: "Test Band plays original music." } };
const market = {
  ...introduction,
  bookingProfile: { ...introduction.bookingProfile, homeCity: "Example City", homeRegion: "Example Region",
    genres: ["Rock"], targetCapacityMin: 50, targetCapacityMax: 150 }
};
const preferences = { ...market, bookingPreferences: { minFeeMinor: 0, blackoutDates: [] } };
const lead = { ...preferences, hasVenueOrLead: true };
const template = { ...lead, hasPitchTemplate: true };
const draft = { ...template, hasDraftCampaign: true };

test("recorded details advance the first-run checklist through all six steps", () => {
  const cases = [
    [freshBand, false, 0, "profile", "/band?from=first-run#booking-intro"],
    [introduction, false, 1, "booking_profile", "/band?from=first-run#booking-profile"],
    [market, false, 1, "booking_profile", "/booking-agent?tab=settings&from=first-run#booking-preferences"],
    [preferences, false, 2, "venues", "/venues?from=first-run#add-venue"],
    [lead, false, 3, "press_kit", "/band/epk?from=first-run"],
    [lead, true, 4, "templates", "/booking?tab=campaigns&from=first-run-template#first-pitch-template"],
    [template, true, 5, "first_campaign", "/booking?tab=campaigns&from=first-run#new-campaign"],
    [draft, true, 6, null, undefined]
  ];
  for (const [input, reviewed, completed, nextStepId, href] of cases) {
    const status = applyFirstRunPressKitReview(buildFirstRunChecklist(input), reviewed);
    assert.equal(status.total, 6);
    assert.equal(status.completed, completed);
    assert.equal(status.nextStepId, nextStepId);
    assert.equal(status.steps.find((step) => step.id === nextStepId)?.href, href);
    assert.ok(status.steps.every((step) => step.detail && step.href));
  }
});

test("missing region, minimum fee, or saved availability keeps booking profile open", () => {
  for (const input of [
    { ...preferences, bookingProfile: { ...market.bookingProfile, homeRegion: " " } },
    { ...preferences, bookingPreferences: { minFeeMinor: null, blackoutDates: [] } },
    { ...preferences, bookingPreferences: { minFeeMinor: 0, blackoutDates: null } }
  ]) {
    assert.equal(buildFirstRunChecklist(input).nextStepId, "booking_profile");
  }
});

test("the first question offers three jobs, and only the pitch job leads to booking", () => {
  const choices = firstRunChoices({ hasShowAhead: false });
  assert.deepEqual(choices.map(({ id, href }) => [id, href]), [
    ["promote", "/operations?tab=events#ops-add-event"],
    ["dates", "/booking?tab=campaigns&from=first-run#new-campaign"],
    ["active", "/social#social-composer"]
  ]);
  for (const { id, title, detail } of choices) if (id !== "dates") assert.doesNotMatch(`${title} ${detail}`, /pitch|booking|gmail/i);
  assert.equal(firstRunChoices({ hasShowAhead: true })[0].href, "/operations?tab=events#upcoming-shows");
});

test("Home asks owners and managers what is first until a show, a post or a pitch exists", () => {
  const fresh = buildFirstRunChecklist(freshBand);
  assert.equal(asksWhatFirst(fresh, "owner"), true);
  assert.equal(asksWhatFirst(fresh, "member"), true);
  assert.equal(asksWhatFirst(fresh, "viewer"), false);
  assert.equal(asksWhatFirst(applyFirstRunPressKitReview(fresh, true), "owner"), true);
  for (const started of ["hasShow", "hasPost", "hasDraftCampaign"]) {
    assert.equal(asksWhatFirst(buildFirstRunChecklist({ ...freshBand, [started]: true }), "owner"), false, started);
  }
});
