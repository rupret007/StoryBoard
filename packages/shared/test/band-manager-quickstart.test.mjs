import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bookingCopyLintViolations } from "../dist/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const doc = readFileSync(join(root, "docs/band-manager-quickstart.md"), "utf8");
const index = readFileSync(join(root, "docs/README.md"), "utf8");

test("the quickstart is one page of day-to-day steps and names the coming work", () => {
  assert.match(doc, /Open \*\*Dashboard\*\*/);
  assert.match(doc, /\*\*Today\*\*/);
  assert.match(doc, /\*\*Digest\*\*/);
  assert.match(doc, /Filter Today by band/);
  assert.match(doc, /Email me this report \(draft\)\*\* puts the open band's report\s+in Approvals/);
  assert.match(doc, /3 things that need you/);
  assert.match(doc, /\*\*Booking replies\*\*/);
  assert.match(doc, /\*\*hold\*\*/);
  assert.match(doc, /\*\*Approvals\*\*/);
  assert.match(doc, /advance/);
  assert.match(doc, /\*\*settlement\*\*/);
  assert.match(doc, /\*\*Manager\*\*/);
  assert.match(doc, /Grok Bot/);
  assert.match(doc, /coming[\s\S]*#310/i);
  assert.match(doc, /#312/);
  assert.match(doc, /#313/);
  assert.match(doc, /#314/);
  assert.match(doc, /#315/);
  assert.match(doc, /Nothing is sent/);
  assert.equal(doc.includes("covers"), false);
  assert.equal(doc.includes("originals"), false);
  assert.deepEqual(bookingCopyLintViolations(doc), []);
  assert.match(index, /band-manager-quickstart\.md/);
});
