import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { OperationsService } = require("../dist/operations/operations.service.js");

const aborted = Object.assign(new Error("TransactionWriteConflict"), {
  name: "DriverAdapterError", cause: { originalCode: "40001", kind: "TransactionWriteConflict" }
});
const gig = {
  type: "gig", status: "confirmed", title: "Test show", timezone: "America/Chicago",
  startsAt: "2040-06-10T18:00:00Z", endsAt: "2040-06-10T21:00:00Z"
};

function setup(failures, blockSecond = false) {
  const commits = [];
  const locks = [];
  let attempts = 0;
  const empty = { findMany: async () => [] };
  const client = {
    $transaction: async (work, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      attempts++;
      const tx = {
        $executeRaw: async (strings, ...values) => { locks.push([strings.join("?"), ...values]); return 0; },
        audits: [], approvals: [], events: [],
        managerSettings: { findUnique: async () => null },
        bookingOpportunity: empty, memberUnavailability: empty, memberUnavailabilityRule: empty,
        bandEvent: {
          findMany: async () => blockSecond && attempts > 1
            ? [{ ...gig, id: "other", startsAt: new Date(gig.startsAt) }] : [],
          create: async ({ data }) => {
            const row = { ...data, id: "event-" + attempts, approvals: [] };
            tx.events.push(row);
            return row;
          },
          findFirst: async () => tx.events[0]
        }
      };
      const result = await work(tx);
      // Fail at COMMIT, after all three writes. None survive an abort.
      if (failures.length) throw failures.shift();
      commits.push(tx);
      return result;
    }
  };
  const service = new OperationsService({ client }, {
    log: async (entry, tx) => tx.audits.push(entry)
  }, {
    createMany: async (_artist, specs, { tx }) => tx.approvals.push(...specs)
  });
  return { create: () => service.createEvent("band", gig, "Owner", "op"), attempts: () => attempts, commits, locks };
}

test("the first attempt queues only on its own band's lock", async () => {
  const f = setup([]);
  await f.create();
  assert.deepEqual(f.locks, [["SELECT pg_advisory_xact_lock(hashtext(?))", "band"]]);
  assert.equal(f.commits.length, 1);
});

test("a confirmed show survives a proven pg commit abort with only one event, audit and Calendar approval", async () => {
  const f = setup([aborted, { code: "P2034" }]);
  const created = await f.create();
  assert.equal(f.attempts(), 3);
  assert.equal(f.commits.length, 1);
  const [tx] = f.commits;
  assert.deepEqual(tx.events.map((e) => e.id), [created.id]);
  assert.deepEqual(tx.audits.map((a) => [a.aggregateId, a.action]), [[created.id, "event.created"]]);
  assert.deepEqual(tx.approvals.map((a) => [a.eventId, a.actionType]), [[created.id, "calendar_hold_batch"]]);
});

test("a fresh attempt rechecks the date and never bypasses a new show conflict", async () => {
  const f = setup([aborted], true);
  await assert.rejects(f.create(), (err) => err.getStatus?.() === 409 && err.message.includes("Test show"));
  assert.equal(f.attempts(), 2);
  assert.equal(f.commits.length, 0);
});

test("event creation stops at three aborts and never replays an uncertain commit", async () => {
  const f = setup([aborted, aborted, aborted]);
  await assert.rejects(f.create(), (err) => err.getStatus?.() === 409 && /try again/i.test(err.message) && !/changed/i.test(err.message));
  assert.equal(f.attempts(), 3);
  assert.deepEqual(f.locks, [
    ["SELECT pg_advisory_xact_lock(hashtext(?))", "band"],
    ["SELECT pg_advisory_xact_lock(hashtext(?))", "band"],
    ['LOCK TABLE "BandEvent" IN SHARE ROW EXCLUSIVE MODE']
  ]);
  assert.equal(f.commits.length, 0);
  for (const error of [
    new Error("connection closed"), { code: "P2002" },
    { name: "DriverAdapterError", cause: { originalCode: "08006", kind: "TransactionWriteConflict" } },
    { name: "DriverAdapterError", cause: { originalCode: "40001", kind: "Unknown" } }
  ]) {
    const uncertain = setup([error]);
    await assert.rejects(uncertain.create(), (e) => e === error);
    assert.equal(uncertain.attempts(), 1);
  }
});
