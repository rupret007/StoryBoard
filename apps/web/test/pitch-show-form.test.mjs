import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("a saved room with a blank city asks for the city and submits the manager's answer", async () => {
  let harness, submitted;
  const { PitchShowForm } = loadWebModule("../src/app/(app)/booking-campaigns/pitch-show-form.tsx", {
    imports: {
      react: { useState: (...args) => harness.useState(...args) },
      "@/lib/api": { scopedApiFetch: () => async (_, { json }) => { submitted = json.show; } }
    },
    globals: { FormData: Map, AbortSignal }
  });
  harness = mountComponent(PitchShowForm);
  const venue = { name: "Town Hall", city: "  " };
  const form = harness.render({
    artistId: "band", campaignId: "summer", onSaved() {},
    recipient: { id: "pitch", prospect: { name: venue.name, city: "Other town", venue } }
  });
  const city = elements(form).find(el => el.props.name === "city");
  assert.ok(city?.props.required);
  assert.equal(city.props.defaultValue, "");
  await form.props.onSubmit({ preventDefault() {}, currentTarget: [
    ["title", "Opening night"], ["date", "2041-06-21"], ["time", "19:00"],
    ["timezone", "America/Chicago"], ["city", "Denton"], ["fee", ""]
  ] });
  assert.equal(submitted.venueName, venue.name);
  assert.equal(submitted.city, "Denton");
});
