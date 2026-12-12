import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const shared = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../dist/index.js")).href);

test("clipboard redaction removes a parenthesized phone with no space", () => {
  const text = shared.scrubCopiedField("Call (214)555-1234 or (214) 555-0199 tonight");
  assert.equal(text.includes("214"), false);
  assert.equal(text.includes("555"), false);
  assert.match(text, /Call \[redacted\] or \[redacted\] tonight/);
});
