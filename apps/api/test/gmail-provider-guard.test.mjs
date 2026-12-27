import test from "node:test";
import assert from "node:assert/strict";
import { GMAIL_NOT_CONNECTED } from "@storyboard/shared";
import { BadRequestException } from "@nestjs/common";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};
const [guard, registry, scopes] = await Promise.all([
  load("approvals/gmail-provider-guard.js"),
  load("integrations/build-registry.js"),
  load("integrations/google-oauth.constants.js")
]);
const { assertGmailProviderReady, classifyGmailSource, gmailRealRequired } = guard;

const ready = (mode, source) => ({ mode, source });

test("gmail guard is off unless BOOKING_GMAIL_REQUIRE_REAL is exactly true", () => {
  assert.equal(gmailRealRequired({}), false);
  assert.equal(gmailRealRequired({ BOOKING_GMAIL_REQUIRE_REAL: "1" }), false);
  assert.equal(gmailRealRequired({ BOOKING_GMAIL_REQUIRE_REAL: "true" }), true);
});

test("gmail guard refuses mock Gmail for draft and send batches when required", () => {
  for (const actionType of ["outbound_email_batch", "outbound_email_send_batch"]) {
    assert.throws(() => assertGmailProviderReady(actionType, ready("mock", "mock"), true), BadRequestException);
    assert.doesNotThrow(() => assertGmailProviderReady(actionType, ready("real", "artist"), true));
    // A non-pitch email is refused too, unless the mailbox is an explicit non-production simulation.
    assert.throws(() => assertGmailProviderReady(actionType, ready("mock", "mock"), false), BadRequestException);
    assert.doesNotThrow(() => assertGmailProviderReady(actionType, { ...ready("mock", "mock"), simulation: true }, false));
  }
});

test("gmail guard ignores non-Gmail actions", () => {
  for (const actionType of ["calendar_hold_batch", "drive_ensure_folder", "social_post_batch"]) {
    assert.doesNotThrow(() => assertGmailProviderReady(actionType, ready("mock", "mock"), true));
    assert.doesNotThrow(() => assertGmailProviderReady(actionType, ready("real", "env"), true));
  }
});

test("a band with no connection is refused even when GOOGLE_OAUTH_REFRESH_TOKEN makes Gmail real", () => {
  const env = {
    GOOGLE_CLIENT_ID: "example-client",
    GOOGLE_CLIENT_SECRET: "example-placeholder",
    GOOGLE_OAUTH_REFRESH_TOKEN: "deployment-wide-refresh-token",
    GOOGLE_CALENDAR_DEFAULT_ID: undefined,
    GOOGLE_DRIVE_ROOT_FOLDER_ID: undefined,
    BANDSINTOWN_APP_ID: undefined,
    TICKETMASTER_API_KEY: undefined
  };
  const shared = registry.buildAdapterRegistry(env);
  assert.equal(shared.gmail.mode, "real", "the env refresh token still builds a real adapter (the hazard)");
  assert.equal(classifyGmailSource(false, shared.gmail.mode), "env");
  for (const actionType of ["outbound_email_batch", "outbound_email_send_batch"]) {
    assert.throws(
      () => assertGmailProviderReady(actionType, { mode: shared.gmail.mode, source: classifyGmailSource(false, shared.gmail.mode) }, true),
      BadRequestException
    );
  }
  const artist = registry.buildAdapterRegistry(env, {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    refreshToken: "this-band-refresh-token",
    scopes: [scopes.GMAIL_SCOPE],
    calendarId: "primary"
  });
  assert.equal(artist.gmail.mode, "real");
  assert.equal(classifyGmailSource(true, artist.gmail.mode), "artist");
  assert.doesNotThrow(() =>
    assertGmailProviderReady("outbound_email_send_batch", { mode: artist.gmail.mode, source: classifyGmailSource(true, artist.gmail.mode) }, true)
  );
});

test("an approved draft reply fails closed when Gmail is read-only and real Gmail is required", () => {
  const env = {
    GOOGLE_CLIENT_ID: "example-client",
    GOOGLE_CLIENT_SECRET: "example-placeholder",
    GOOGLE_OAUTH_REFRESH_TOKEN: undefined,
    GOOGLE_CALENDAR_DEFAULT_ID: undefined,
    GOOGLE_DRIVE_ROOT_FOLDER_ID: undefined,
    BANDSINTOWN_APP_ID: undefined,
    TICKETMASTER_API_KEY: undefined
  };
  const readonly = registry.buildAdapterRegistry(env, {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    refreshToken: "this-band-refresh-token",
    scopes: ["openid", "email", scopes.GMAIL_READONLY_SCOPE],
    calendarId: "primary"
  });
  assert.equal(readonly.gmail.mode, "mock", "read access cannot create a Gmail draft");
  const source = classifyGmailSource(true, readonly.gmail.mode);
  assert.equal(source, "mock");
  assert.throws(
    () => assertGmailProviderReady("outbound_email_batch", { mode: readonly.gmail.mode, source }, true),
    (error) => error instanceof BadRequestException && error.message === GMAIL_NOT_CONNECTED
  );
  // A read-only grant is no longer the only thing that stops an email: without real Gmail required,
  // the provider check itself refuses it, because the band has no Gmail that can draft.
  assert.throws(
    () => assertGmailProviderReady("outbound_email_batch", { mode: readonly.gmail.mode, source }, false),
    (error) => error instanceof BadRequestException && error.message === GMAIL_NOT_CONNECTED
  );
  assert.throws(
    () => guard.assertReadonlyGrantDoesNotSimulate("outbound_email_batch", { mode: readonly.gmail.mode, source }, true),
    (error) => error instanceof BadRequestException && /reading only/.test(error.message) && /Nothing was sent/.test(error.message)
  );
  assert.doesNotThrow(() => guard.assertReadonlyGrantDoesNotSimulate("outbound_email_batch", { mode: "mock", source: "mock" }, false));
});

test("delivery failures distinguish confirmed rejection from uncertainty without storing provider details", () => {
  const rejected = { response: { status: 403, data: { error: { code: 403, message: "private detail" } } } };
  assert.deepEqual(guard.classifyGmailDeliveryFailure(rejected), { status: "failed", error: "Gmail rejected this email." });
  for (const error of [new Error("private detail"), { response: { status: 503 } }, { response: { status: 403 } }]) {
    assert.deepEqual(guard.classifyGmailDeliveryFailure(error), { status: "unknown", error: "Gmail did not confirm this email was sent." });
  }
});
