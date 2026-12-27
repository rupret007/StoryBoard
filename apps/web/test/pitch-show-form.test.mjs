import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function mountForm() {
  let harness, submitted;
  const { PitchShowForm } = loadWebModule("../src/app/(app)/booking-campaigns/pitch-show-form.tsx", {
    imports: {
      react: { useState: (...args) => harness.useState(...args) },
      "@/lib/api": { scopedApiFetch: () => async (_, { json }) => { submitted = json.show; } }
    },
    globals: { FormData: Map, AbortSignal }
  });
  harness = mountComponent(PitchShowForm);
  return { render: harness.render.bind(harness), submission: () => submitted };
}

test("a saved room with a blank city asks for the city and submits the manager's answer", async () => {
  const { render, submission } = mountForm();
  const venue = { name: "Town Hall", city: "  " };
  const form = render({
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
  const submitted = submission();
  assert.equal(submitted.venueName, venue.name);
  assert.equal(submitted.city, "Denton");
});

test("the fee field submits the recorded guarantee and currency ahead of the proposal, including zero", async () => {
  for (const guaranteeMinor of [52550, 0]) {
    const { render, submission } = mountForm();
    const form = render({
      artistId: "band", campaignId: "summer", onSaved() {},
      recipient: { id: "pitch", prospect: { name: "Town Hall", venue: { name: "Town Hall", city: "Victoria" } },
        opportunity: { proposedFeeMinor: 35000, proposedCurrency: "USD", event: { guaranteeMinor, currency: "CAD" } } }
    });
    const fee = elements(form).find(el => el.props.name === "fee");
    assert.equal(fee.props.defaultValue, (guaranteeMinor / 100).toFixed(2));
    assert.equal(fee.props.readOnly, true);
    await form.props.onSubmit({ preventDefault() {}, currentTarget: [
      ["title", "Opening night"], ["date", "2041-06-21"], ["time", "19:00"],
      ["timezone", "America/Vancouver"], ["fee", fee.props.defaultValue]
    ] });
    const submitted = submission();
    assert.equal(submitted.feeMinor, guaranteeMinor);
    assert.equal(submitted.currency, "CAD");
  }
});
