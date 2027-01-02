import assert from "node:assert/strict";
import test from "node:test";
import manager from "../dist/manager/manager.service.js";

test("two API instances completing setup together save one lineup and one starter plan", (t) => checkConcurrentSetup(t, "ReadCommitted"));

test("a waiting setup sees the saved lineup even when the database defaults to repeatable read", (t) =>
  checkConcurrentSetup(t, "RepeatableRead"));

async function checkConcurrentSetup(t, defaultIsolation) {
  const artistId = "new-band";
  const input = { profile: { bandMode: "hybrid" }, members: [{ name: "Alex" }] };
  const lineup = [];
  let profile = null;
  let unlocked = Promise.resolve();
  const client = {
    async $transaction(work, { isolationLevel = defaultIsolation } = {}) {
      // Repeatable Read keeps the snapshot taken before the band lock waits.
      const snapshot = profile;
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
            findUnique: async () => isolationLevel === "RepeatableRead" ? snapshot : profile,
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
}

test("after a band lock timeout a fresh transaction sees the other member's saved setup", async (t) => {
  const timeout = Object.assign(new Error("lock timeout"), {
    code: "P2010",
    meta: { driverAdapterError: { cause: { originalCode: "55P03" } } }
  });
  const transaction = t.mock.fn(async (work) => {
    const firstAttempt = transaction.mock.callCount() === 0;
    return work({
      $queryRaw: async () => { if (firstAttempt) throw timeout; },
      artistOperatingProfile: { findUnique: async () => ({ intakeCompletedAt: new Date() }) }
    });
  });
  const service = new manager.ManagerService({ client: { $transaction: transaction } }, {}, {});
  await assert.rejects(service.completeIntake("new-band", { profile: {}, members: [] }, "Alex", "member"),
    { status: 409, message: /setup is already saved.*refresh/i });
  assert.equal(transaction.mock.callCount(), 2);
});
