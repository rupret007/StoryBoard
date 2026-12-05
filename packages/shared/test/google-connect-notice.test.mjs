import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { googleConnectNotice } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("a successful connect says so and that nothing was sent", () => {
  const notice = googleConnectNotice({ connected: "1" });
  assert.equal(notice.tone, "success");
  assert.equal(notice.title, "Gmail connected");
  assert.match(notice.detail, /Nothing was sent/);
  assert.match(notice.detail, /approve each one/);
});

test("every callback failure code reads as plain English and never echoes the code", () => {
  const codes = ["access_denied", "not_authorized", "session_mismatch", "invalid_state", "missing_code_or_state",
    "token_exchange_failed", "no_refresh_token_retry_with_consent", "oauth_not_configured", "encryption_not_configured"];
  for (const code of codes) {
    const notice = googleConnectNotice({ error: code });
    assert.equal(notice.tone, "error", code);
    assert.ok(!`${notice.title} ${notice.detail}`.includes(code), code);
    assert.ok(!/_/.test(`${notice.title} ${notice.detail}`), `${code}: no machine words`);
  }
  assert.match(googleConnectNotice({ error: "not_authorized" }).title, /Only an owner/);
  assert.match(googleConnectNotice({ error: "access_denied" }).detail, /cancelled\. Nothing changed\./);
});

test("unknown or hostile codes get a generic message; an error wins over success; nothing shows otherwise", () => {
  const odd = googleConnectNotice({ error: "<script>alert(1)</script>" });
  assert.deepEqual(odd, { tone: "error", title: "Gmail was not connected", detail: "Something went wrong with the Google sign-in. Tap Connect Gmail again." });
  assert.equal(googleConnectNotice({ error: "toString" }).title, "Gmail was not connected");
  assert.equal(googleConnectNotice({ connected: "1", error: "access_denied" }).tone, "error");
  assert.equal(googleConnectNotice({}), null);
  assert.equal(googleConnectNotice({ connected: "0" }), null);
});
