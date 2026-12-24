import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "src/app/(app)/prospects/prospects-client.tsx"), "utf8");

test("a saved prospect email stays marked for a person to check", () => {
  assert.match(client, /Check this saved email before using it\./);
  assert.match(client, /Check the saved website before using it\./);
});
