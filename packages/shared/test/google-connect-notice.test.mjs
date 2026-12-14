import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { bookingCopyLintViolations, googleConnectNotice } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("a successful connect says so and that nothing was sent", () => {
  const notice = googleConnectNotice({ connected: "1" });
  assert.equal(notice.tone, "success");
  assert.equal(notice.title, "Gmail connected");
  assert.match(notice.detail, /Nothing was sent/);
  assert.match(notice.detail, /Approve and send/);
  assert.match(notice.detail, /select the band you connected before opening Approvals/i);
});

test("every callback failure code reads as plain English and never echoes the code", () => {
  const nextSteps = {
    access_denied: /choose Connect Gmail or Reconnect Gmail/i,
    not_authorized: /Ask an owner/,
    session_mismatch: /Sign in again/,
    band_unavailable: /Open the band/,
    invalid_state: /choose Connect Gmail or Reconnect Gmail/i,
    missing_code_or_state: /choose Connect Gmail or Reconnect Gmail/i,
    token_exchange_failed: /choose Connect Gmail or Reconnect Gmail/i,
    no_refresh_token_retry_with_consent: /connect Gmail again/,
    oauth_not_configured: /Ask the person who runs StoryBoard/,
    encryption_not_configured: /Ask the person who runs StoryBoard/,
    dev_login_blocked: /Sign in with Google/
  };
  for (const [code, nextStep] of Object.entries(nextSteps)) {
    const notice = googleConnectNotice({ error: code });
    assert.equal(notice.tone, "error", code);
    assert.ok(!`${notice.title} ${notice.detail}`.includes(code), code);
    assert.ok(!/_/.test(`${notice.title} ${notice.detail}`), `${code}: no machine words`);
    assert.match(notice.detail, nextStep);
    assert.deepEqual(bookingCopyLintViolations(`${notice.title} ${notice.detail}`), []);
  }
  assert.match(googleConnectNotice({ error: "not_authorized" }).title, /Only an owner/);
  assert.match(googleConnectNotice({ error: "access_denied" }).title, /cancelled/);
});

test("unknown or hostile codes get a generic message; an error wins over success; nothing shows otherwise", () => {
  const odd = googleConnectNotice({ error: "<script>alert(1)</script>" });
  assert.equal(odd.tone, "error");
  assert.match(odd.detail, /choose Connect Gmail or Reconnect Gmail/i);
  assert.doesNotMatch(odd.detail, /script|alert\(1\)/);
  assert.equal(googleConnectNotice({ error: "toString" }).title, "Gmail was not connected");
  assert.equal(googleConnectNotice({ connected: "1", error: "access_denied" }).tone, "error");
  assert.equal(googleConnectNotice({}), null);
  assert.equal(googleConnectNotice({ connected: "0" }), null);
});

test("Connect inbox reading says whether Gmail read access was granted", () => {
  const on = googleConnectNotice({ connected: "1", inboxReading: "on" });
  assert.equal(on.tone, "success");
  assert.match(on.detail, /never sends, marks mail read or changes labels/);
  assert.match(on.detail, /Turn it off/);
  const notGranted = googleConnectNotice({ connected: "1", inboxReading: "not_granted" });
  assert.equal(notGranted.tone, "error");
  assert.match(notGranted.detail, /Connect inbox reading/);
  assert.equal(googleConnectNotice({ connected: "1", inboxReading: "<b>" }).title, "Gmail connected");
  for (const notice of [on, notGranted, googleConnectNotice({ error: "dev_login_blocked" })]) {
    assert.deepEqual(bookingCopyLintViolations(`${notice.title} ${notice.detail}`), []);
  }
});
