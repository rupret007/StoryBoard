import assert from "node:assert/strict";
import test from "node:test";
import { teamRoleChangeNeedsPro } from "../dist/index.js";

test("only raising a mate's access is the Pro-gated role change", () => {
  // Free advice must match the server gate: promotions need Pro, demotions do not.
  assert.equal(teamRoleChangeNeedsPro("viewer", "member"), true);
  assert.equal(teamRoleChangeNeedsPro("viewer", "owner"), true);
  assert.equal(teamRoleChangeNeedsPro("member", "owner"), true);
  assert.equal(teamRoleChangeNeedsPro("member", "viewer"), false);
  assert.equal(teamRoleChangeNeedsPro("owner", "member"), false);
  assert.equal(teamRoleChangeNeedsPro("owner", "viewer"), false);
  assert.equal(teamRoleChangeNeedsPro("member", "member"), false);
});
