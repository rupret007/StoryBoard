import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { compileFunction } from "node:vm";

const require = createRequire(import.meta.url);
const { MANAGER_PLAN_TEMPLATE_VERSION, managerPlanTemplate } = require("../src/manager/manager-plan.ts");
const ManagerService = loadManagerService();

function loadManagerService() {
  if (existsSync(new URL("../dist/manager/manager.service.js", import.meta.url))) {
    require("reflect-metadata");
    return require("../dist/manager/manager.service.js").ManagerService;
  }

  // A clean checkout has no Nest build or generated Prisma client. Run the
  // two plan methods directly with the real template and conflict classifier.
  const source = readFileSync(new URL("../src/manager/manager.service.ts", import.meta.url), "utf8");
  const methods = source.match(/^  async (?:plan|ensurePlan)\([\s\S]*?^  }/gm);
  assert.equal(methods?.length, 2, "expected both plan and ensurePlan in ManagerService");
  const limit = source.match(/^const MANAGER_PLAN_MAX_ATTEMPTS = .*;$/m)?.[0] ?? "";
  const body = stripTypeScriptTypes(`${limit}
    class ManagerService {
      constructor(prisma, audit) { this.prisma = prisma; this.audit = audit; }
      ${methods.join("\n")}
    }`);
  return compileFunction(`${body}\nreturn ManagerService;`, [], {
    filename: "manager.service.ts",
    contextExtensions: [{
      MANAGER_PLAN_TEMPLATE_VERSION,
      managerPlanTemplate,
      isAbortedSerialization: require("../src/lib/aborted-serialization.ts").isAbortedSerialization,
      isUniqueConstraintViolation: require("../src/lib/aborted-serialization.ts").isUniqueConstraintViolation,
      ManagerGoalStatus: { active: "active" },
      ManagerInitiativeStatus: { active: "active" },
      ConflictException: class extends Error { getStatus() { return 409; } }
    }]
  })();
}

const artistId = "artist-a";
const conflict = () => Object.assign(new Error("Transaction failed due to a write conflict or a deadlock. Please retry your transaction"), { code: "P2034" });
// The pg adapter can surface the same abort at COMMIT without a Prisma code.
const commitAbort = () => Object.assign(new Error("TransactionWriteConflict"), { name: "DriverAdapterError", cause: { originalCode: "40001", kind: "TransactionWriteConflict" } });

// Another setup finishing at the same moment inserted the same (artistId, sourceKey) first.
const uniqueViolation = () => Object.assign(new Error("Unique constraint failed on the fields: (`artistId`,`sourceKey`)"), { code: "P2002" });

/**
 * In-memory stand-in for the plan tables. A transaction works on a private
 * draft; a queued failure aborts at commit, after every write, so nothing from
 * the failed attempt survives — the way a real serialization failure behaves.
 */
function setup(failures) {
  const store = { goals: [], initiatives: [], tasks: [] };
  const audits = [];
  let attempts = 0;
  let commits = 0;
  const bySourceKey = (rows, where) => rows.find((row) => row.artistId === where.artistId_sourceKey.artistId && row.sourceKey === where.artistId_sourceKey.sourceKey) ?? null;
  const create = (rows, prefix, data) => { const row = { id: `${prefix}-${rows.length + 1}`, ...data }; rows.push(row); return row; };
  const update = (rows, { where, data }) => { const row = rows.find((candidate) => candidate.id === where.id); Object.assign(row, data); return row; };
  const txClient = (draft) => ({
    managerGoal: {
      findUnique: async ({ where }) => bySourceKey(draft.goals, where),
      findFirst: async () => null,
      create: async ({ data }) => create(draft.goals, "goal", data),
      update: async (args) => update(draft.goals, args)
    },
    managerInitiative: {
      findUnique: async ({ where }) => bySourceKey(draft.initiatives, where),
      findFirst: async () => null,
      create: async ({ data }) => create(draft.initiatives, "initiative", data),
      update: async (args) => update(draft.initiatives, args)
    },
    task: {
      findUnique: async ({ where }) => bySourceKey(draft.tasks, where),
      findFirst: async () => null,
      create: async ({ data }) => create(draft.tasks, "task", data),
      update: async (args) => update(draft.tasks, args)
    }
  });
  const client = {
    artistOperatingProfile: { findUnique: async () => ({ artistId, bandMode: "original", intakeCompletedAt: new Date("2026-07-01T00:00:00.000Z") }) },
    managerGoal: {
      findMany: async ({ where }) => store.goals
        .filter((goal) => goal.artistId === where.artistId && goal.sourceKey.startsWith(where.sourceKey.startsWith))
        .map((goal) => ({
          ...goal,
          initiatives: store.initiatives.filter((initiative) => initiative.goalId === goal.id).map((initiative) => ({ ...initiative, tasks: store.tasks.filter((task) => task.initiativeId === initiative.id) })),
          progressEvents: []
        }))
    },
    $transaction: async (work, options) => {
      assert.equal(options?.isolationLevel, "Serializable");
      attempts += 1;
      const draft = { goals: [...store.goals], initiatives: [...store.initiatives], tasks: [...store.tasks] };
      const result = await work(txClient(draft));
      if (failures.length) throw failures.shift();
      Object.assign(store, draft);
      commits += 1;
      return result;
    }
  };
  const service = new ManagerService({ client }, { log: async (entry) => { audits.push(entry); } }, { get: () => false });
  return { ensure: () => service.ensurePlan(artistId, "owner@test", "operator-a"), store, audits, attempts: () => attempts, commits: () => commits };
}

test("a plan transaction that fails once with P2034 is retried and saves exactly one plan", async () => {
  const template = managerPlanTemplate("original");
  const expected = {
    goals: template.goals.length,
    initiatives: template.goals.length,
    tasks: template.goals.reduce((total, goal) => total + goal.initiative.tasks.length, 0)
  };
  const fixture = setup([conflict()]);
  const save = fixture.ensure();
  await assert.doesNotReject(save, "a single P2034 should not reach the bandleader");
  const plan = await save;

  assert.equal(fixture.attempts(), 2);
  assert.equal(fixture.commits(), 1);
  assert.equal(plan.goals.length, expected.goals);
  assert.deepEqual(plan.created, expected);
  assert.equal(fixture.store.goals.length, expected.goals);
  assert.equal(new Set(fixture.store.goals.map((goal) => goal.sourceKey)).size, expected.goals);
  assert.equal(fixture.store.initiatives.length, expected.initiatives);
  assert.equal(fixture.store.tasks.length, expected.tasks);
  assert.deepEqual(fixture.audits.map((entry) => entry.action), ["manager.plan_ensured"]);
});

test("a plan insert that loses the unique index to a simultaneous save is replayed and saves one plan", async () => {
  const template = managerPlanTemplate("original");
  const fixture = setup([uniqueViolation()]);
  const plan = await fixture.ensure();
  assert.equal(fixture.attempts(), 2);
  assert.equal(fixture.commits(), 1);
  assert.equal(plan.goals.length, template.goals.length);
  assert.deepEqual(plan.created, { goals: template.goals.length, initiatives: template.goals.length, tasks: template.goals.reduce((total, goal) => total + goal.initiative.tasks.length, 0) });
  assert.equal(new Set(fixture.store.goals.map((goal) => goal.sourceKey)).size, template.goals.length);
});

test("a conflict that never clears stops after a few attempts with a plain try-again message and saves nothing", async () => {
  const fixture = setup([conflict(), conflict(), conflict(), conflict(), conflict(), conflict()]);
  await assert.rejects(fixture.ensure(), (error) => {
    assert.doesNotMatch(error.message, /write conflict or a deadlock|another band/i);
    assert.match(error.message, /try again/i);
    assert.equal(error.getStatus?.(), 409);
    return true;
  });
  assert.equal(fixture.attempts(), 3);
  assert.equal(fixture.commits(), 0);
  assert.equal(fixture.store.goals.length, 0);
  assert.equal(fixture.audits.length, 0);
});

test("a plan transaction the pg adapter aborts at commit with SQLSTATE 40001 is retried", async () => {
  const fixture = setup([commitAbort()]);
  const plan = await fixture.ensure();
  assert.equal(fixture.attempts(), 2);
  assert.equal(fixture.commits(), 1);
  assert.equal(plan.goals.length, managerPlanTemplate("original").goals.length);
  assert.equal(new Set(fixture.store.goals.map((goal) => goal.sourceKey)).size, fixture.store.goals.length);
});

test("an unknown transaction failure is never replayed", async () => {
  const fixture = setup([Object.assign(new Error("connection closed"), { name: "DriverAdapterError", cause: { kind: "TransactionClosed" } })]);
  await assert.rejects(fixture.ensure(), /connection closed/);
  assert.equal(fixture.attempts(), 1);
  assert.equal(fixture.store.goals.length, 0);
});
