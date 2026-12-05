import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { checkDeliverableEmail, isDeliverableEmail } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("ordinary addresses are deliverable", () => {
  for (const address of ["owner@band.com", " member.name+tag@mail.co.uk ", "a@b-c.io"]) assert.equal(isDeliverableEmail(address), true, address);
});

test("local sign-in identities and reserved domains are not, with a reason", () => {
  assert.deepEqual(checkDeliverableEmail("dev@localhost"), { ok: false, reason: "malformed" }, "no dot in the domain");
  assert.deepEqual(checkDeliverableEmail("dev@box.localhost"), { ok: false, reason: "reserved_domain" });
  assert.deepEqual(checkDeliverableEmail("x@host.local"), { ok: false, reason: "reserved_domain" });
  assert.deepEqual(checkDeliverableEmail("x@site.test"), { ok: false, reason: "reserved_domain" });
  assert.deepEqual(checkDeliverableEmail("x@site.example"), { ok: false, reason: "reserved_domain" });
  assert.deepEqual(checkDeliverableEmail(""), { ok: false, reason: "empty" });
  assert.deepEqual(checkDeliverableEmail(null), { ok: false, reason: "empty" });
});

test("header-injection and malformed shapes are refused", () => {
  for (const address of ["a@b.com\r\nBcc: c@d.com", "a b@c.com", "a@b.com, c@d.com", "<a@b.com>", "a@@b.com", "a@b", "a@-b.com", "a@b.c0m"]) {
    assert.equal(isDeliverableEmail(address), false, JSON.stringify(address));
  }
});
