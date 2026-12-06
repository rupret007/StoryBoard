import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const notice = shared.bookingReplySyncNotice;

test("names zero, singular and plural new replies when nothing failed", () => {
  assert.equal(notice({ created: 0, failed: 0 }), "0 new replies found.");
  assert.equal(notice({ created: 1, failed: 0 }), "1 new reply found.");
  assert.equal(notice({ created: 4, failed: 0 }), "4 new replies found.");
});

test("names failed threads with a retry hint, and keeps 'new replies' off a zero-created summary", () => {
  const one = notice({ created: 0, failed: 1 });
  assert.match(one, /1 tracked thread could not be checked\./);
  assert.match(one, /Check for replies to try again\./);
  assert.doesNotMatch(one, /0 new/);
  const many = notice({ created: 0, failed: 3 });
  assert.match(many, /3 tracked threads could not be checked\./);
  assert.match(many, /Check for replies to try again\./);
  assert.doesNotMatch(many, /0 new/);
});

test("surfaces both the created and the failed count in one notice", () => {
  const both = notice({ created: 2, failed: 3 });
  assert.match(both, /2 new replies found\./);
  assert.match(both, /3 tracked threads could not be checked\./);
  assert.match(both, /Check for replies to try again\./);
});
