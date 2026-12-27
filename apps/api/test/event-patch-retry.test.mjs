import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { setImmediate } from "node:timers";
import { URL } from "node:url";
import { compileFunction } from "node:vm";

const require = createRequire(import.meta.url);
const OperationsService = loadOperationsService();

function loadOperationsService() {
  if (existsSync(new URL("../dist/operations/operations.service.js", import.meta.url)) &&
      existsSync(new URL("../dist/generated/prisma/enums.js", import.meta.url))) {
    require("reflect-metadata");
    return require("../dist/operations/operations.service.js").OperationsService;
  }

  // A clean checkout has no Nest build or Prisma client. Run the source with
  // the same transaction, Calendar and retry logic, without the Nest decorator.
  function load(file, start, names, dependencies) {
    const source = readFileSync(new URL(`../src/operations/${file}.ts`, import.meta.url), "utf8");
    const index = source.indexOf(start);
    assert.notEqual(index, -1, `Missing ${start} in ${file}.ts`);
    const body = source.slice(index).replace(/^export /gm, "").replace(/^@Injectable\(\)/m, "");
    // Resolve the lazy import to the source service in this unbuilt checkout.
    const js = stripTypeScriptTypes(body, { mode: "transform" })
      .replace('import("./show-promotion.service")', "promotionModule");
    return compileFunction(`${js}\nreturn { ${names} };`, [], {
      filename: `${file}.ts`, contextExtensions: [dependencies]
    })();
  }

  const dates = load("member-unavailability", "export const dateOnly", "eventLocalDate", {
    instantToDateTimeLocal: require("../../../packages/shared/src/zoned-date-time.ts").instantToDateTimeLocal
  });
  const logistics = load("event-logistics", "export const EVENT_LOGISTICS_POLICY_VERSION",
    "EVENT_LOGISTICS_POLICY_VERSION, eventLogisticsCalendarInclude, planEventLogisticsApprovals, assessEventLogistics", { createHash });
  const calendar = load("calendar-approval", "export async function queueShowCalendarApproval", "queueShowCalendarApproval", logistics);
  const retry = require("../src/lib/aborted-serialization.ts");
  const promotionModule = load("show-promotion.service", "const fingerprint", "ShowPromotionService", {
    createHash, SHOW_PROMOTION_APPROVAL: "show_promotion_review"
  });
  const promotion = load("prepare-show-promotion", "export async function prepareShowPromotionIfReady",
    "prepareShowPromotionIfReady", { ...retry, promotionModule });
  return load("operations.service", "const dateFields", "OperationsService", {
    ...dates, ...logistics, ...calendar,
    ...retry, ...promotion,
    SHOW_STALE_WRITE_MESSAGE: "stale show",
    ConflictException: class extends Error { getStatus() { return 409; } }
  }).OperationsService;
}

const aborted = Object.assign(new Error("TransactionWriteConflict"), {
  name: "DriverAdapterError", cause: { originalCode: "40001", kind: "TransactionWriteConflict" }
});
const existing = {
  id: "show-1", artistId: "band", type: "gig", status: "confirmed", title: "Test show",
  updatedAt: new Date("2040-06-01T12:00:00Z"),
  timezone: "America/Chicago", startsAt: new Date("2040-06-10T18:00:00Z"), endsAt: new Date("2040-06-10T21:00:00Z"),
  setlistId: null, opportunityId: null, approvals: [], venue: null, contact: null, schedule: [], tasks: [], deals: [],
  invoices: [], expenses: [], settlement: null, participants: [], setlist: null, project: null
};
const patch = { title: "Test show renamed", locationName: "The Hall" };

function setup(failures) {
  const commits = [];
  const locks = [];
  let attempts = 0;
  const client = {
    $transaction: async (work, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      attempts++;
      // Every attempt reads the committed row; nothing from an aborted attempt survives.
      const row = { ...(commits.at(-1)?.row ?? existing) };
      const tx = {
        $executeRaw: async (strings, ...values) => { locks.push([strings.join("?"), ...values]); return 0; },
        row, audits: [], approvals: [],
        // The driver's raw statement is where pg raises the conflict under Serializable.
        $executeRawUnsafe: async () => { if (failures.length) throw failures.shift(); },
        bandEvent: {
          findFirst: async () => row,
          update: async ({ data }) => {
            await tx.$executeRawUnsafe('UPDATE "BandEvent" SET "title" = $1 WHERE "id" = $2');
            Object.assign(row, data);
            return { ...row };
          }
        }
      };
      const result = await work(tx);
      commits.push(tx);
      return result;
    }
  };
  const service = new OperationsService({ client }, {
    log: async (entry, tx) => tx.audits.push(entry)
  }, {
    createMany: async (_artist, specs, { tx }) => tx.approvals.push(...specs)
  });
  return { service, client, patch: () => service.patchEvent("band", "show-1", patch, "Owner", "op"), attempts: () => attempts, commits, locks };
}

test("a stale show save cannot undo a bandmate's load-in or commit a second audit or approval", async () => {
  const { service, commits } = setup([]);
  const expectedUpdatedAt = existing.updatedAt.toISOString();
  const loadInAt = "2040-06-10T16:30:00.000Z";
  const saved = await service.patchEvent("band", "show-1", { expectedUpdatedAt, loadInAt }, "Alex", "op-a");

  await assert.rejects(
    service.patchEvent("band", "show-1", { expectedUpdatedAt, loadInAt: null }, "Sam", "op-b"),
    (error) => error.getStatus?.() === 409
  );
  assert.equal(commits.length, 1);
  const [tx] = commits;
  assert.equal(tx.row.loadInAt.toISOString(), loadInAt);
  assert.ok(saved.updatedAt > existing.updatedAt);
  assert.equal(Object.hasOwn(tx.row, "expectedUpdatedAt"), false);
  assert.deepEqual(tx.audits.map((entry) => entry.metadata.fields), [["loadInAt"]]);
  assert.equal(tx.approvals.length, 1);
});

test("only a change to the facts the show editors save makes an open draft stale", async () => {
  const { service, commits } = setup([]);
  const opened = await service.patchEvent("band", "show-1", { loadInAt: "2040-06-10T16:30:00.000Z" }, "Alex", "op-a");
  assert.match(opened.factsVersion, /^[0-9a-f]{16}$/);

  // Show night: after-show facts, the live song and a calendar link all move updatedAt.
  Object.assign(commits.at(-1).row, { attendance: 84, postShowNotes: "Good room", liveSetlistItemId: "song-2",
    calendarEventId: "cal-1", updatedAt: new Date(opened.updatedAt.getTime() + 60_000) });
  const saved = await service.patchEvent("band", "show-1",
    { expectedFactsVersion: opened.factsVersion, productionNotes: "Bring DI boxes" }, "Sam", "op-b");
  assert.equal(saved.productionNotes, "Bring DI boxes");
  assert.equal(saved.attendance, 84);
  assert.equal(Object.hasOwn(commits.at(-1).row, "expectedFactsVersion"), false);
  assert.deepEqual(commits.at(-1).audits.map((entry) => entry.metadata.fields), [["productionNotes"]]);

  // Sam's notes are such a fact, so a draft opened before them is refused.
  await assert.rejects(
    service.patchEvent("band", "show-1", { expectedFactsVersion: opened.factsVersion, productionNotes: null }, "Alex", "op-a"),
    (error) => error.getStatus?.() === 409
  );
  assert.equal(commits.length, 2);
});

test("the first attempt queues only on its own band's lock", async () => {
  const f = setup([]);
  await f.patch();
  assert.deepEqual(f.locks, [["SELECT pg_advisory_xact_lock(hashtext(?))", "band"]]);
  assert.equal(f.commits.length, 1);
});

// Force an abort across the service boundary after a bandmate renames the show.
// A replay would overwrite that edit or miss the title/start repeat check.
// The readiness query tests below exercise the helper's own error handling.
function promotionStep({ service, commits }, failures) {
  const calls = [];
  service.afterEventWrite = async (_artistId, eventId) => {
    if (!calls.length) {
      assert.equal(commits.length, 1);
      assert.equal(commits[0].row.id, eventId);
      commits[0].row.title = "Bandmate's title";
    }
    calls.push(eventId);
    if (failures.length) throw failures.shift();
  };
  return calls;
}

function createSetup() {
  const commits = [];
  let attempts = 0;
  let created = 0;
  const client = {
    $transaction: async (work, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      attempts++;
      const tx = {
        $executeRaw: async () => 0,
        audits: [],
        bandEvent: {
          findFirst: async ({ where, select }) => {
            if (!select) return tx.row ?? commits.find(({ row }) => row.id === where.id)?.row;
            const match = commits.find(({ row }) => row.title === where.title && +row.startsAt === +where.startsAt);
            return match ? { id: match.row.id } : null;
          },
          create: async ({ data }) => {
            created++;
            tx.row = { ...existing, ...data, id: `show-${created + 1}` };
            return tx.row;
          }
        }
      };
      const result = await work(tx);
      commits.push(tx);
      return result;
    }
  };
  const service = new OperationsService({ client }, {
    log: async (entry, tx) => tx.audits.push(entry)
  }, {
    createMany: async () => { throw new Error("a draft show queues no calendar approval"); }
  });
  const input = { type: "gig", status: "draft", title: "Test show", timezone: "America/Chicago", startsAt: "2040-06-10T18:00:00Z", endsAt: "2040-06-10T21:00:00Z" };
  return {
    service, client,
    create: () => service.createEvent("band", input, "Owner", "op"),
    attempts: () => attempts, commits, created: () => created
  };
}

test("saving a show retries a proven pg serialization abort and saves it once", async () => {
  const f = setup([aborted]);
  const saved = await f.patch();
  assert.equal(f.attempts(), 2);
  assert.equal(f.commits.length, 1);
  const [tx] = f.commits;
  assert.equal(saved.id, "show-1");
  assert.equal(saved.title, "Test show renamed");
  assert.equal(saved.locationName, "The Hall");
  assert.deepEqual(tx.audits.map((a) => [a.aggregateId, a.action]), [["show-1", "event.updated"]]);
  assert.deepEqual(tx.approvals.map((a) => [a.eventId, a.actionType]), [["show-1", "calendar_hold_batch"]]);
});

test("saving a show stops at three aborts and asks the band to try again", async () => {
  const f = setup([aborted, aborted, aborted]);
  await assert.rejects(f.patch(), (err) => err.getStatus?.() === 409 && /try again/i.test(err.message) && !/changed/i.test(err.message));
  assert.equal(f.attempts(), 3);
  assert.deepEqual(f.locks, [
    ["SELECT pg_advisory_xact_lock(hashtext(?))", "band"],
    ["SELECT pg_advisory_xact_lock(hashtext(?))", "band"],
    ['LOCK TABLE "BandEvent" IN SHARE ROW EXCLUSIVE MODE']
  ]);
  assert.equal(f.commits.length, 0);
});

test("saving a show never replays an uncertain commit", async () => {
  for (const error of [
    new Error("connection closed"), { code: "P2002" },
    { name: "DriverAdapterError", cause: { originalCode: "08006", kind: "TransactionWriteConflict" } },
    { name: "DriverAdapterError", cause: { originalCode: "40001", kind: "Unknown" } }
  ]) {
    const uncertain = setup([error]);
    await assert.rejects(uncertain.patch(), (e) => e === error);
    assert.equal(uncertain.attempts(), 1);
    assert.equal(uncertain.commits.length, 0);
  }
});

test("a save that loses the race waits, then lands beside the winner", async () => {
  // Both saves take their snapshot before either commits, so pg aborts the second at COMMIT.
  // The loser waits before it reads again, so its replay sees the winner's commit.
  const row = { ...existing };
  let version = 0;
  let attempts = 0;
  const commits = [];
  const client = {
    $transaction: async (work) => {
      attempts++;
      const seen = version;
      const tx = {
        $executeRaw: async () => 0,
        audits: [], approvals: [],
        bandEvent: {
          findFirst: async () => ({ ...row }),
          update: async ({ data }) => {
            await new Promise((resolve) => setImmediate(resolve));
            Object.assign(row, data);
            return { ...row };
          }
        }
      };
      const result = await work(tx);
      if (version !== seen) throw aborted;
      version++;
      commits.push(tx);
      return result;
    }
  };
  const service = new OperationsService({ client }, {
    log: async (entry, tx) => tx.audits.push(entry)
  }, {
    createMany: async (_artist, specs, { tx }) => tx.approvals.push(...specs)
  });
  const [left, right] = await Promise.all([
    service.patchEvent("band", "show-1", { title: "Left title" }, "Owner", "op"),
    service.patchEvent("band", "show-1", { title: "Right title" }, "Owner", "op")
  ]);
  assert.equal(attempts, 3);
  assert.equal(commits.length, 2);
  assert.equal(left.id, "show-1");
  assert.equal(right.id, "show-1");
  assert.equal([left.title, right.title].sort().join("|"), "Left title|Right title");
  assert.deepEqual(commits.map((tx) => tx.audits.map((a) => a.action)), [["event.updated"], ["event.updated"]]);
  assert.deepEqual(commits.map((tx) => tx.approvals.length), [1, 1]);
});

test("a show change that went through is not saved again when promotion drafts hit a conflict", async () => {
  const f = setup([]);
  const promotion = promotionStep(f, [aborted]);
  const saved = await f.patch();
  assert.equal(f.commits.length, 1);
  assert.equal(f.attempts(), 1);
  assert.deepEqual(f.commits[0].audits.map((a) => [a.aggregateId, a.action]), [["show-1", "event.updated"]]);
  assert.deepEqual(f.commits[0].approvals.map((a) => [a.eventId, a.actionType]), [["show-1", "calendar_hold_batch"]]);
  assert.equal(promotion.length, 2);
  assert.equal(saved.title, "Test show renamed");
  assert.equal(f.commits.at(-1).row.title, "Bandmate's title");
});

test("a show that was added is not added again when promotion drafts hit a conflict", async () => {
  const f = createSetup();
  const promotion = promotionStep(f, [aborted]);
  const saved = await f.create();
  assert.equal(f.commits.length, 1);
  assert.equal(f.attempts(), 1);
  assert.equal(f.created(), 1);
  assert.deepEqual(f.commits[0].audits.map((a) => [a.aggregateId, a.action]), [["show-2", "event.created"]]);
  assert.equal(promotion.length, 2);
  assert.equal(saved.id, "show-2");
});

test("a committed show change is returned even if promotion conflicts on all three attempts", async () => {
  const f = setup([]);
  const promotion = promotionStep(f, Array(10).fill(aborted));
  const save = f.patch();
  await assert.doesNotReject(save, "the show change already committed");
  const saved = await save;
  assert.equal(f.commits.length, 1);
  assert.equal(saved.id, "show-1");
  assert.equal(saved.title, patch.title);
  assert.equal(promotion.length, 3);
  assert.equal(f.attempts(), 1);
  assert.deepEqual(f.commits[0].audits.map((a) => a.action), ["event.updated"]);
  assert.deepEqual(f.commits[0].approvals.map((a) => a.actionType), ["calendar_hold_batch"]);
});

test("a newly added show is returned even if promotion conflicts on all three attempts", async () => {
  const f = createSetup();
  const promotion = promotionStep(f, Array(10).fill(aborted));
  const save = f.create();
  await assert.doesNotReject(save, "the new show already committed");
  const saved = await save;
  assert.equal(f.commits.length, 1);
  assert.equal(saved.id, "show-2");
  assert.equal(promotion.length, 3);
  assert.equal(f.attempts(), 1);
  assert.equal(f.created(), 1);
  assert.deepEqual(f.commits[0].audits.map((a) => a.action), ["event.created"]);
});

for (const operation of ["create", "patch"]) {
  test(`${operation} retries a 40001 in the promotion readiness query without repeating the save`, async () => {
    const f = operation === "create" ? createSetup() : setup([]);
    const reads = [];
    const reviews = [];
    f.client.bandEvent = {
      findFirst: async ({ where }) => {
        reads.push({ where, commits: f.commits.length });
        if (reads.length === 1) {
          Object.assign(f.commits[0].row, { title: "Bandmate's title", status: "confirmed", locationName: "The Hall" });
          throw aborted;
        }
        return f.commits[0].row;
      }
    };
    // A bandmate may already have prepared the review when we read again.
    f.client.approvalRequest = { findFirst: async ({ where }) => {
      reviews.push(where);
      return { id: "review" };
    } };
    const saved = await f[operation]();
    const read = { where: { id: saved.id, artistId: "band" }, commits: 1 };
    assert.deepEqual(reads, [read, read]);
    assert.deepEqual(reviews, [{ artistId: "band", eventId: saved.id, actionType: "show_promotion_review" }]);
    assert.equal(f.attempts(), 1);
    assert.equal(f.commits.length, 1);
    assert.equal(f.commits[0].row.title, "Bandmate's title");
    assert.deepEqual(f.commits[0].audits.map((a) => a.action), [operation === "create" ? "event.created" : "event.updated"]);
  });
}

test("promotion stops at three proven aborts and never retries an uncertain failure", async () => {
  for (const [failure, attempts] of [
    [aborted, 3], [{ code: "P2034" }, 3], [new Error("connection closed"), 1], [{ code: "P2002" }, 1]
  ]) {
    const f = setup([]);
    let reads = 0;
    f.client.bandEvent = { findFirst: async () => { reads++; throw failure; } };
    const saved = await f.patch();
    assert.equal(saved.title, patch.title);
    assert.equal(reads, attempts);
    assert.equal(f.commits.length, 1);
    assert.equal(f.commits[0].audits.length, 1);
  }
});
