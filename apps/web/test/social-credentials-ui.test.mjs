import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "src/app/(app)/social/social-client.tsx"), "utf8");
const connections = readFileSync(join(root, "src/app/(app)/social/social-connections.tsx"), "utf8");

test("the composer shows plain posting status instead of an adapter badge", () => {
  assert.doesNotMatch(client, /Mock adapters|Real adapters|Mock mode/);
  assert.match(client, /socialPublishingStatus\(workspace\?\.adapterMode === "real" \? "real" : "mock"\)/);
  assert.match(client, /data-testid="social-publishing-status"/);
});

test("this week's plan fills the composer note without drafting or posting", () => {
  assert.match(client, /scopedApiFetch\(artistId\)<SocialWeeklyPlanList>\("\/manager\/social-weekly-plans"\)/);
  assert.match(client, /socialComposerSeeds\(list,/);
  assert.match(client, /data-testid="social-plan-seeds"/);
  const start = client.indexOf("function applySeed");
  const apply = client.slice(start, client.indexOf("\n  }\n", start));
  assert.match(apply, /setNote\(seed\.note\)/);
  assert.doesNotMatch(apply, /apiFetch|drop\(|approve/);
  assert.match(client, /className="sb-btn-secondary min-h-11 w-full justify-start px-3 text-left text-sm"/);
});

test("Disconnect is owner-only, confirmed in two steps, and calls the credential endpoint", () => {
  assert.match(connections, /isOwner && confirmDisconnect !== row\.provider/);
  assert.match(connections, /isOwner && confirmDisconnect === row\.provider/);
  assert.match(connections, /`\/integrations\/connections\/\$\{encodeURIComponent\(row\.provider\)\}`, \{ method: "DELETE" \}/);
  assert.match(connections, /socialConnectionLine\(row\)/);
  for (const id of ["social-disconnect-${row.provider}", "social-disconnect-confirm-${row.provider}"]) {
    const at = connections.indexOf(id);
    assert.ok(at > 0, id);
    assert.match(connections.slice(connections.lastIndexOf("<button", at), at), /min-h-11/);
  }
});
