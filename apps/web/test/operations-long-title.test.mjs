import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "src/app/(app)/operations/operations-client.tsx"), "utf8");

test("event cards and settlement rows let unbroken titles wrap inside the phone viewport", () => {
  assert.match(client, /<div className="min-w-0"><p className="font-medium \[overflow-wrap:anywhere\]">\{event\.title\}<\/p>/);
  assert.match(client, /<div className="min-w-0 flex-1"><p className="font-medium \[overflow-wrap:anywhere\]">\{settlement\.event\.title\}<\/p>/);
});
