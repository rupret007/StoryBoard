import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";

test("Team explains Pro and the Free alternative in the role details before any change action", () => {
  const source = readFileSync(new URL("../src/app/(app)/team/team-client.tsx", import.meta.url), "utf8");
  const details = source.slice(source.indexOf("{open ? ("), source.indexOf('aria-label={`Change '));
  assert.match(details, /higher role requires BandDuder Pro/i);
  assert.match(details, /On Free, remove them and invite them again with the right role/i);
  assert.doesNotMatch(details, /upgrade/i);
});
