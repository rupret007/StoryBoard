import test from "node:test";
import assert from "node:assert/strict";
import controllerMod from "../dist/integrations/personal-google.controller.js";
import constants from "../dist/integrations/google-oauth.constants.js";

const { PersonalGoogleController } = controllerMod;
function fixture(label = "owner@example.test", existing = null) {
  const calls = [];
  const tx = {
    integrationConnection: {
      findUnique: async () => ({ id: "band-grant", accountLabel: label, status: "active", scopes: [constants.GMAIL_SCOPE],
        encryptedSecrets: { blob: "encrypted" }, updatedAt: new Date() }),
      deleteMany: async (args) => { calls.push(["delete", args]); return { count: 1 }; }
    },
    personalGoogleConnection: {
      findUnique: async () => existing,
      create: async (args) => { calls.push(["create", args]); }
    }
  };
  const prisma = { client: { $transaction: async (fn) => fn(tx) } };
  const membership = { resolveArtistId: async (id, _session, artist) => calls.push(["member", id, artist]) };
  const roles = { assertOwner: async (id, artist) => calls.push(["owner", id, artist]) };
  return { controller: new PersonalGoogleController(prisma, membership, roles), calls };
}
const operator = { id: "owner", email: "owner@example.test" };
test("moving a matching grant requires owner authorization and preserves encrypted credentials", async () => {
  const { controller, calls } = fixture();
  await controller.moveBandConnection("band", operator);
  assert.deepEqual(calls.slice(0, 2), [["member", "owner", "band"], ["owner", "owner", "band"]]);
  assert.equal(calls[2][0], "delete");
  assert.equal(calls[3][1].data.operatorId, "owner");
  assert.deepEqual(calls[3][1].data.encryptedSecrets, { blob: "encrypted" });
});
test("moving another account or overwriting a personal grant is refused", async () => {
  for (const f of [fixture("other@example.test"), fixture(undefined, { status: "active" })]) {
    await assert.rejects(f.controller.moveBandConnection("band", operator));
    assert.equal(f.calls.some(([kind]) => kind === "delete" || kind === "create"), false);
  }
});
