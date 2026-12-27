import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { operatorActionErrorMessage } from "../../../packages/shared/src/operator-api-error.ts";

// Exercise the provider policy in a clean checkout, before Nest and Prisma are built.
// Only the exception wrapper is a stand-in. Use the real operator-facing messages.
const hooks = registerHooks({
  resolve(name, context, nextResolve) {
    if (name === "@nestjs/common") {
      return { shortCircuit: true, url: "data:text/javascript,export class BadRequestException extends Error {}" };
    }
    if (name === "@storyboard/shared") {
      return { shortCircuit: true, url: new URL("../../../packages/shared/src/operator-api-error.ts", import.meta.url).href };
    }
    return nextResolve(name, context);
  }
});
const { assertGmailProviderReady, classifyGmailSource, gmailRealRequired } = await import("../src/approvals/gmail-provider-guard.ts");
hooks.deregister();

for (const action of ["outbound_email_batch", "outbound_email_send_batch"]) {
  test(`${action} refuses a disconnected campaign with BOOKING_GMAIL_REQUIRE_REAL unset`, () => {
    // Without a grant, the adapter is either a mock or a shared deployment mailbox.
    for (const mode of ["mock", "real"]) {
      const readiness = { mode, source: classifyGmailSource(false, mode), campaign: true };
      assert.throws(() => assertGmailProviderReady(action, readiness, gmailRealRequired({})), error => {
        const text = operatorActionErrorMessage({ status: 400, message: error.message }, "Could not confirm delivery.");
        assert.match(text, /Gmail is not connected.*Nothing was drafted or sent/i);
        assert.match(text, /Manage email accounts.*copy the message/i);
        return true;
      }, mode);
    }
  });
}
