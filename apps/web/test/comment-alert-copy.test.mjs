import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const alert = readFileSync(join(root, "src/app/(app)/dashboard/comment-alert.tsx"), "utf8");
const hub = readFileSync(join(root, "src/app/(app)/dashboard/home-hub.tsx"), "utf8");

test("the Home comment alert names the band and keeps comment text off the reminder", () => {
  assert.match(hub, /artistName=\{artistName\}/);
  assert.match(alert, /artistName \? `\$\{artistName\} · ` : ""/);
  assert.match(alert, /reply to review/);
  assert.doesNotMatch(alert, /comment text|authorLabel|review\.comment/);
});

test("the Home comment alert marks the provider account unverified", () => {
  assert.match(alert, /Account unverified\./);
});
