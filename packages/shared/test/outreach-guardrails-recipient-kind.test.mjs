import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, codes, intent } from "./fixtures/outreach/evaluate.mjs";

for (const [recipientKind, askKind, keys] of [
  ["venue", "open_existing_bill", ["window", "set_length", "link"]],
  ["promoter", "open_existing_bill", ["window"]],
  ["local_band", "show_swap", ["home"]],
  ["festival", "festival_submission", ["festival", "year", "submission"]],
  ["press_radio", "radio_play", ["outlet", "angle", "release", "link"]],
  ["fan", "fan_announcement", ["event", "link"]]
]) test(recipientKind + " needs its own facts", () => {
  const result = codes({ body: "Hello", intent: { ...intent, recipientKind, askKind } }, { recipientKind });
  for (const key of keys) assert.ok(result.includes("required_field_missing:" + key));
  if (recipientKind === "fan") assert.ok(result.includes("fan_without_consent"));
});
test("the server decides who receives the pitch, even without intent", () => {
  assert.ok(codes({}, { recipientKind: "promoter" }).includes("template_kind_mismatch"));
  assert.ok(codes({ intent: null, body: "Could we open for a similar act?" }, { recipientKind: "promoter" }).includes("template_kind_mismatch"));
  assert.ok(codes({}, { recipientKind: null }).includes("recipient_kind_unknown"));
});
