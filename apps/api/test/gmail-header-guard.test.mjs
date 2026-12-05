import test from "node:test";
import assert from "node:assert/strict";
import mod from "../dist/integrations/adapters/gmail/real-gmail.adapter.js";

const { rfc822, flattenHeaderText, UnsafeEmailHeaderError, RealGmailAdapter } = mod;
const base = { to: "booker@venue.com", subject: "Friday at the club", body: "Hi there,\nAre you booking March?" };

test("a normal pitch builds with one To header and CRLF line endings", () => {
  const raw = rfc822({ ...base, inReplyTo: "<abc@mail.gmail.com>" });
  const head = raw.split("\r\n\r\n")[0].split("\r\n");
  assert.deepEqual(head.filter((line) => /^To:/i.test(line)), ["To: booker@venue.com"]);
  assert.ok(head.includes("In-Reply-To: <abc@mail.gmail.com>"));
  assert.ok(raw.endsWith("Hi there,\r\nAre you booking March?"));
});

test("a To or In-Reply-To with a line break is refused, so no Bcc can be injected", () => {
  for (const to of ["booker@venue.com\r\nBcc: someone@else.com", "booker@venue.com\nBcc: x@y.com", "booker@venue.com\rX: y", "a@b.com\u0000"]) {
    assert.throws(() => rfc822({ ...base, to }), (err) => err instanceof UnsafeEmailHeaderError && /To header/.test(err.message) && /Nothing was sent/.test(err.message));
  }
  assert.throws(() => rfc822({ ...base, inReplyTo: "<a@b>\r\nBcc: x@y.com" }), /In-Reply-To header/);
});

test("the adapter refuses before any Google call is made", async () => {
  const adapter = new RealGmailAdapter("synthetic-client", "synthetic-secret", "synthetic-refresh");
  await assert.rejects(adapter.sendMessage({ ...base, to: "a@b.com\r\nBcc: c@d.com" }), UnsafeEmailHeaderError);
  await assert.rejects(adapter.draftMessage({ ...base, to: "a@b.com\nBcc: c@d.com" }), UnsafeEmailHeaderError);
});

test("subject line breaks are still flattened, not refused, including a bare CR, LF, CRLF and NUL", () => {
  for (const subject of ["Line one\r\nBcc: x@y.com", "Line one\rBcc: x@y.com", "Line one\nBcc: x@y.com", "Line one\u0000Bcc: x@y.com", "Line one\u007fBcc: x@y.com"]) {
    const raw = rfc822({ ...base, subject });
    const head = raw.split("\r\n\r\n")[0].split("\r\n");
    assert.deepEqual(head.filter((line) => /^Subject:/i.test(line)), ["Subject: Line one Bcc: x@y.com"], JSON.stringify(subject));
    assert.equal(head.some((line) => /^Bcc:/i.test(line)), false, JSON.stringify(subject));
    assert.equal(head.some((line) => [...line].some((ch) => { const c = ch.charCodeAt(0); return c < 0x20 || c === 0x7f; })), false, "no control character remains in any header line");
  }
  assert.equal(flattenHeaderText("  hello\r\nworld\r!\u0000 "), "hello world !");
});

test("a caller-supplied header with a bare CR or any other control character is refused", () => {
  assert.throws(
    () => rfc822({ ...base, headers: { "List-Unsubscribe": "https://example.com\runsubscribe" } }),
    (err) => err instanceof UnsafeEmailHeaderError && /custom header/.test(err.message) && /Nothing was sent/.test(err.message)
  );
  const raw = rfc822({ ...base, headers: { "List-Unsubscribe": "<mailto:off@venue.com>" } });
  assert.ok(raw.includes("List-Unsubscribe: <mailto:off@venue.com>"));
});
