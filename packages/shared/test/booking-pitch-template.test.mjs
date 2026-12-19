import assert from "node:assert/strict";
import test from "node:test";
import shared from "../dist/index.js";

const {
  artistBookingProfileSchema, bookingCampaignCreateSchema, renderBookingPitch, renderBookingPitchText, renderBookingTemplate,
  splitPitchTemplate, starterPitchTemplates, templateVariableErrors
} = shared;

test("pitch variables validate for starter and saved templates", () => {
  for (const { kind, bodyTemplate } of starterPitchTemplates) {
    const pitch = splitPitchTemplate(kind, bodyTemplate);
    assert.deepEqual(templateVariableErrors(bodyTemplate), []);
    assert.ok(bookingCampaignCreateSchema.safeParse({ name: "Example Pitch", ...pitch }).success);
    assert.match(pitch.bodyTemplate, /\{\{openDates\}\}/);
  }
  const values = { artistName: "Test Band", contactName: "Example Booker" };
  assert.equal(renderBookingTemplate("Hi {{contactName}}, from {{artistName}}.", values),
    "Hi Example Booker, from Test Band.");
  const template = "Hi {{contactName}},  \r\n\r\n{{bandFacts}}\r\n\r\n{{openDates}}\n{{liveVideoUrl}}\n\nThanks! ";
  assert.equal(renderBookingTemplate(template, values), "Hi Example Booker,  \r\n\r\n\r\n\r\n\n\n\nThanks! ");
  assert.equal(renderBookingPitchText(template, values), "Hi Example Booker,\n\nThanks!");
});

test("a first-pitch subject cannot take the saved press kit out of the email body", () => {
  const pressKitUrl = "https://example.test/epk";
  const values = { contactName: "Example Booker", pressKitUrl };
  for (const subjectTemplate of ["Booking inquiry {{pressKitUrl}}", "{{pressKitUrl}}"]) {
    assert.deepEqual(renderBookingPitch({
      subjectTemplate,
      bodyTemplate: "Hi {{contactName}}. Do you have an open date?\n\nPress kit: {{pressKitUrl}}"
    }, values), {
      subject: "Booking inquiry",
      body: `Hi Example Booker. Do you have an open date?\n\nPress kit: ${pressKitUrl}`
    });
  }
});

test("show nights and draw accept empty nights and zero draw and reject invalid values", () => {
  for (const preferredShowDays of [[], [0, 1, 2, 3, 4, 5, 6]]) {
    assert.ok(artistBookingProfileSchema.safeParse({ preferredShowDays, typicalDraw: 0 }).success);
  }
  for (const preferredShowDays of [[0, 0], [-1], [7], [0.5], [0, 1, 2, 3, 4, 5, 6, 6]]) {
    assert.equal(artistBookingProfileSchema.safeParse({ preferredShowDays }).success, false);
  }
  for (const typicalDraw of [-1, 100001, 1.5]) {
    assert.equal(artistBookingProfileSchema.safeParse({ typicalDraw }).success, false);
  }
});

test("starter, final follow-up and saved pitch drafts avoid long dashes", () => {
  for (const { kind, bodyTemplate } of [...starterPitchTemplates,
    { kind: "pitch_followup", bodyTemplate: shared.BOOKING_FINAL_FOLLOW_UP_TEMPLATE },
    { kind: "pitch_first", bodyTemplate: "Subject: Show \u2014 {{artistName}}\n\nMay\u2013June" }
  ]) {
    const draft = renderBookingPitch(splitPitchTemplate(kind, bodyTemplate), { artistName: "Test\u2014Band" }, kind);
    assert.doesNotMatch(draft.subject + draft.body, /[\u2013\u2014]/);
  }
});
