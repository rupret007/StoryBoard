import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { canActOnApproval, TEAM_ROLE_PRODUCT_NAMES, TEAM_ROLE_POLICY } = createRequire(import.meta.url)("../dist/index.js");

test("Team send descriptions follow the same approval policy used at decision and execution", () => {
  for (const [role, email, social] of [
    ["owner", true, true], ["member", true, false], ["viewer", false, false]
  ]) {
    assert.equal(canActOnApproval(role, "outbound_email_batch"), email);
    assert.equal(canActOnApproval(role, "social_post_batch"), social);
    const copy = TEAM_ROLE_POLICY[role].send;
    assert.equal(copy.includes("Can send approved email"), email);
    assert.equal(copy.includes("and publish approved social posts"), social);
    if (email && !social) {
      assert.ok(copy.includes("Only an " + TEAM_ROLE_PRODUCT_NAMES.owner + " can publish social posts"));
      assert.ok(TEAM_ROLE_POLICY[role].approve.includes(TEAM_ROLE_PRODUCT_NAMES.owner));
    }
  }
  assert.equal(canActOnApproval("unknown", "social_post_batch"), false);
});
