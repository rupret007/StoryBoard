import assert from "node:assert/strict";
import test from "node:test";
import { applyFirstRunPressKitReview, buildFirstRunChecklist, getFirstRunCardStep } from "../dist/setup-status.js";

const freshBand = {
  artistId: "test-band", bandName: "Test Band", bookingProfile: null,
  bookingPreferences: null, hasVenueOrLead: false, hasPitchTemplate: false, hasDraftCampaign: false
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
    [lead, true, 4, "templates", "/booking-campaigns?from=first-run-template#first-pitch-template"],
    [template, true, 5, "first_campaign", "/booking-campaigns?from=first-run#new-campaign"],
    [draft, true, 6, null, undefined]
  ];
  for (const [input, reviewed, completed, nextStepId, href] of cases) {
    const status = applyFirstRunPressKitReview(buildFirstRunChecklist(input), reviewed);
    assert.equal(status.total, 6);
    assert.equal(status.completed, completed);
    assert.equal(status.nextStepId, nextStepId);
    assert.equal(getFirstRunCardStep(status, "owner")?.href, href);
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

test("the card is owner-only and goes away once the workspace has a pitch draft", () => {
  const initial = buildFirstRunChecklist(freshBand);
  assert.equal(getFirstRunCardStep(initial, "viewer"), null);
  assert.equal(getFirstRunCardStep(initial, "member"), null);
  assert.equal(getFirstRunCardStep(buildFirstRunChecklist({ ...freshBand, hasDraftCampaign: true }), "owner"), null);
});
