import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { BookingCampaignsController } = require("../dist/booking/booking-campaigns.controller.js");

test("manual send requires workflow permission and explicit confirmation", async () => {
  const calls = [];
  const campaigns = { recordManualSend: async (...args) => { calls.push(args); return { id: "recipient" }; } };
  const membership = { resolveArtistId: async () => "band" };
  const roles = { assertCanMutateWorkflow: async (operator, band) => { assert.equal(operator, "operator"); assert.equal(band, "band"); } };
  const controller = new BookingCampaignsController(campaigns, {}, membership, roles);
  const operator = { id: "operator", email: "operator@example.test" };
  for (const body of [undefined, {}, { confirmed: false }, { confirmed: true, extra: true }]) {
    await assert.rejects(() => controller.recordManualSend("campaign", "recipient", body, operator, {}, "band"),
      (error) => error.getStatus() === 400);
  }
  assert.equal(calls.length, 0);
  await controller.recordManualSend("campaign", "recipient", { confirmed: true }, operator, {}, "band");
  assert.deepEqual(calls[0], ["band", "campaign", "recipient", operator.email, operator.id]);
  await controller.removeManualSend("campaign", "recipient", operator, {}, "band");
  assert.deepEqual(calls[1], ["band", "campaign", "recipient", operator.email, operator.id, true]);
  roles.assertCanMutateWorkflow = async () => { throw new Error("forbidden"); };
  await assert.rejects(() => controller.recordManualSend("campaign", "recipient", { confirmed: true }, operator, {}, "band"), /forbidden/);
  await assert.rejects(() => controller.removeManualSend("campaign", "recipient", operator, {}, "band"), /forbidden/);
  assert.equal(calls.length, 2);
});
