import assert from "node:assert/strict";
import test from "node:test";
import manager from "../dist/manager/manager.service.js";

test("two API instances completing setup together save one lineup and one starter plan", async (t) => {
  const artistId = "new-band";
  const input = { profile: { bandMode: "hybrid" }, members: [{ name: "Alex" }] };
  const lineup = [];
  let profile = null;
  let unlocked = Promise.resolve();
  const client = {
    async $transaction(work) {
      const finished = Promise.withResolvers();
      try {
        return await work({
          // Only a band lock makes the next transaction wait for this one.
          $queryRaw(_sql, id) {
            assert.equal(id, artistId);
            const previous = unlocked;
            unlocked = finished.promise;
            return previous;
          },
          artistOperatingProfile: {
            findUnique: async () => profile,
            upsert: async ({ create }) => {
              profile = { id: "profile", ...create };
              return profile;
            }
          },
          managerMemoryFact: { upsert: async () => {} },
          bandMember: {
            findMany: async () => lineup.map((name) => ({ name })),
            create: async ({ data }) => {
              lineup.push(data.name);
              return { id: `member-${lineup.length}`, ...data };
            }
          }
        });
      } finally {
        finished.resolve();
      }
    }
  };

  const ensurePlan = t.mock.fn(async () => {});
  const complete = (actor) => {
    const service = new manager.ManagerService({ client }, { log: async () => {} }, {});
    service.ensurePlan = ensurePlan;
    service.generateBrief = async () => ({ id: "brief" });
    return service.completeIntake(artistId, input, `${actor}@example.test`, actor);
  };

  const results = await Promise.allSettled([complete("owner"), complete("member")]);
  assert.deepEqual(lineup, ["Alex"]);
  assert.equal(ensurePlan.mock.callCount(), 1);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const { reason } = results.find((result) => result.status === "rejected");
  assert.equal(reason.getStatus(), 409);
  assert.match(reason.message, /setup is already saved/i);
});
