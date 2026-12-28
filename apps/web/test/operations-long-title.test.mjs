import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "src/app/(app)/operations/operations-client.tsx"), "utf8");
const settlementRow = readFileSync(join(root, "src/app/(app)/operations/settlement-row.tsx"), "utf8");
const showControl = readFileSync(join(root, "src/app/(app)/operations/operations-show-control.tsx"), "utf8");

test("event cards and settlement rows let unbroken titles wrap inside the phone viewport", () => {
  assert.match(client, /<div className="min-w-0"><p className="font-medium \[overflow-wrap:anywhere\]">\{event\.title\}<\/p>/);
  assert.match(settlementRow, /<div className="min-w-0 flex-1"><p className="font-medium \[overflow-wrap:anywhere\]">\{settlement\.event\.title\}<\/p>/);
});

test("the show-control posture cards can shrink and wrap long show titles", () => {
  assert.match(showControl, /ops-show-control-posture" className="mt-3 grid gap-3 lg:grid-cols-3 \[&>\*\]:min-w-0"/);
  assert.match(showControl, /<h2 id="ops-show-control-heading" tabIndex=\{-1\} className="text-xl font-semibold \[overflow-wrap:anywhere\]">\s*\{heading\}/);
  assert.match(showControl, /<h3 className="mt-3 text-lg font-semibold \[overflow-wrap:anywhere\]">\{control\.show\.title\}/);
  assert.match(showControl, /\[overflow-wrap:anywhere\]">\s*\{control\.show\.title\} has no recorded set\./);
});
