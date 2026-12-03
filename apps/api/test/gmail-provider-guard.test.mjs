import test from "node:test";
import assert from "node:assert/strict";
import { BadRequestException } from "@nestjs/common";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(join(dir, "..", "dist", "approvals/gmail-provider-guard.js")).href);
const { assertGmailProviderReady, gmailRealRequired } = mod.default ?? mod;

test("gmail guard is off unless BOOKING_GMAIL_REQUIRE_REAL is exactly true", () => {
  assert.equal(gmailRealRequired({}), false);
  assert.equal(gmailRealRequired({ BOOKING_GMAIL_REQUIRE_REAL: "1" }), false);
  assert.equal(gmailRealRequired({ BOOKING_GMAIL_REQUIRE_REAL: "true" }), true);
});

test("gmail guard refuses mock Gmail for draft and send batches when required", () => {
  for (const actionType of ["outbound_email_batch", "outbound_email_send_batch"]) {
    assert.throws(() => assertGmailProviderReady(actionType, "mock", true), BadRequestException);
    assert.doesNotThrow(() => assertGmailProviderReady(actionType, "real", true));
    assert.doesNotThrow(() => assertGmailProviderReady(actionType, "mock", false));
  }
});

test("gmail guard ignores non-Gmail actions", () => {
  for (const actionType of ["calendar_hold_batch", "drive_ensure_folder", "social_post_batch"]) {
    assert.doesNotThrow(() => assertGmailProviderReady(actionType, "mock", true));
  }
});
