import test from "node:test";
import assert from "node:assert/strict";
import mod from "../dist/integrations/adapters/gmail/real-gmail.adapter.js";

const { rfc822, UnsafeEmailHeaderError, RealGmailAdapter } = mod;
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

test("subject line breaks are still flattened, not refused", () => {
  const raw = rfc822({ ...base, subject: "Line one\r\nBcc: x@y.com" });
  assert.ok(raw.includes("Subject: Line one Bcc: x@y.com\r\n"));
  assert.equal(raw.split("\r\n\r\n")[0].split("\r\n").some((line) => /^Bcc:/i.test(line)), false);
});
