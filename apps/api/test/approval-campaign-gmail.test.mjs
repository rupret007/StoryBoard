import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { GMAIL_NOT_CONNECTED, operatorActionErrorMessage } from "../../../packages/shared/src/operator-api-error.ts";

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
const { assertGmailProviderReady, classifyGmailSource, gmailRealRequired, isVenuePitch } = await import("../src/approvals/gmail-provider-guard.ts");
hooks.deregister();

for (const action of ["outbound_email_batch", "outbound_email_send_batch"]) {
  test(`${action} refuses a disconnected campaign with BOOKING_GMAIL_REQUIRE_REAL unset`, () => {
    // Without a grant, the adapter is either a mock or a shared deployment mailbox.
    for (const mode of ["mock", "real"]) {
      const readiness = { mode, source: classifyGmailSource(false, mode), pitch: true };
      assert.throws(() => assertGmailProviderReady(action, readiness, gmailRealRequired({})), error => {
        const text = operatorActionErrorMessage({ status: 400, message: error.message }, "Could not confirm delivery.");
        assert.match(text, /Gmail is not connected.*Nothing was drafted or sent/i);
        assert.match(text, /Manage email accounts.*copy the message/i);
        return true;
      }, mode);
    }
  });
}

// The six kinds of email that are not venue pitches. Each is a Gmail action, so each
// must be refused for a band with no Google connection of its own.
const kinds = {
  reply: { drafts: [{ message: { to: "booker@example.test", subject: "Re: Booking inquiry", body: "Yes, the room is open." } }], bookingReplyId: "reply-1" },
  "show advance": { drafts: [{ message: { to: "venue@example.test", subject: "Advance - Example Hall", body: "Load-in is at 5pm." } }] },
  "deal email": { drafts: [{ message: { to: "buyer@example.test", subject: "Agreement", body: "Please review the attached agreement." } }] },
  "network note": { drafts: [{ message: { to: "peer@example.test", subject: "Hello from Example Band", body: "We play the same rooms." } }], networkIdentityKey: "k" },
  "quiet-venue follow-up": { drafts: [{ message: { to: "quiet@example.test", subject: "Still interested?", body: "Checking in." } }], quietNudgeFor: "opportunity-1" },
  "weekly report": { drafts: [{ message: { to: "band@example.test", subject: "Your week", body: "Three shows, two replies." } }] }
};

test("every non-pitch email shows the Gmail recovery message for a disconnected band", () => {
  for (const [kind, payload] of Object.entries(kinds)) {
    assert.equal(isVenuePitch(payload), false, `${kind} is not a venue pitch`);
    for (const action of ["outbound_email_batch", "outbound_email_send_batch"]) {
      for (const mode of ["mock", "real"]) {
        const readiness = { mode, source: classifyGmailSource(false, mode) };
        assert.throws(() => assertGmailProviderReady(action, readiness, gmailRealRequired({})),
          error => {
            const shown = operatorActionErrorMessage({ status: 400, message: error.message }, "Could not confirm delivery.");
            assert.equal(shown, GMAIL_NOT_CONNECTED);
            assert.match(shown, /Gmail is not connected.*Nothing was drafted or sent.*Manage email accounts/i);
            return true;
          }, `${kind} / ${action} / ${mode}`);
        // A simulated mailbox outside production is the one exception, and only when real Gmail is not required.
        const simulated = { ...readiness, mode: "mock", source: "mock", simulation: true };
        assert.doesNotThrow(() => assertGmailProviderReady(action, simulated, false), `${kind} / ${action} / simulated`);
        assert.throws(() => assertGmailProviderReady(action, simulated, true), `${kind} / ${action} / simulated but real required`);
      }
    }
  }
});

test("a band with its own Gmail connection is never refused", () => {
  for (const action of ["outbound_email_batch", "outbound_email_send_batch"]) {
    assert.doesNotThrow(() => assertGmailProviderReady(action, { mode: "real", source: classifyGmailSource(true, "real") }, true));
  }
});
