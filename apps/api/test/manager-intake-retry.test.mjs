import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { AuditService } from "../dist/audit/audit.service.js";
import managerPlan from "../dist/manager/manager-plan.js";
import { ManagerService } from "../dist/manager/manager.service.js";

const conflict = () => Object.assign(new Error("Transaction failed due to a write conflict"), { code: "P2034" });
const input = { profile: { bandMode: "original", communicationCadence: "weekly" }, members: [{ name: "Alex" }] };

function intake(failures) {
  const saved = { profile: null, members: [], goals: [], initiatives: [], tasks: [], audits: [] };
  let attempts = 0;
  const table = (rows) => ({
    findUnique: async ({ where }) => rows.find((row) => row.sourceKey === where.artistId_sourceKey.sourceKey) ?? null,
    findFirst: async () => null,
    findMany: async () => rows,
    create: async ({ data }) => {
      const row = { id: String(rows.length + 1), ...data };
      rows.push(row);
      return row;
    }
  });
  const tables = (state) => ({
    $queryRaw: async () => [],
    artistOperatingProfile: {
      findUnique: async () => state.profile,
      upsert: async ({ create }) => (state.profile = { id: "profile", ...create })
    },
    managerMemoryFact: { upsert: async () => {} },
    bandMember: table(state.members),
    managerGoal: table(state.goals),
    managerInitiative: table(state.initiatives),
    task: table(state.tasks),
    auditEvent: table(state.audits)
  });
  const client = {
    ...tables(saved),
    async $transaction(work) {
      const draft = structuredClone(saved);
      const result = await work(tables(draft));
      // Abort at commit, after the plan writes. Discard the entire draft.
      if (draft.goals.length > saved.goals.length) {
        attempts++;
        if (failures.length) throw failures.shift();
      }
      Object.assign(saved, draft);
      return result;
    }
  };
  const service = new ManagerService({ client }, new AuditService({ client }), {});
  const briefs = [];
  service.generateBrief = async (artistId, cadence) => briefs.push({ artistId, cadence });
  return {
    complete: () => service.completeIntake("band", input, "owner@example.test", "owner"),
    saved, briefs, attempts: () => attempts
  };
}

test("Get started retries a P2034 at plan commit and saves the lineup and 90-day plan once", async () => {
  const f = intake([conflict()]);
  await f.complete();
  const { goals } = managerPlan.managerPlanTemplate(input.profile.bandMode);
  assert.equal(f.attempts(), 2);
  assert.deepEqual(f.saved.goals.map((goal) => goal.sourceKey), goals.map((goal) => goal.sourceKey));
  assert.equal(f.saved.initiatives.length, goals.length);
  assert.equal(f.saved.tasks.length, goals.reduce((count, goal) => count + goal.initiative.tasks.length, 0));
  assert.deepEqual(f.saved.members.map((member) => member.name), ["Alex"]);
  assert.ok(f.saved.profile.intakeCompletedAt);
  assert.equal(f.saved.audits.filter((entry) => entry.action === "manager.plan_ensured").length, 1);
  assert.deepEqual(f.briefs, [{ artistId: "band", cadence: "weekly" }]);
});

test("Get started stops after three aborted plans and tells the bandleader to try again", async () => {
  const f = intake([conflict(), conflict(), conflict(), conflict()]);
  await assert.rejects(f.complete, (error) => {
    assert.equal(error.getStatus?.(), 409);
    assert.match(error.message, /try again/i);
    assert.doesNotMatch(error.message, /P2034|transaction|write conflict/i);
    return true;
  });
  assert.equal(f.attempts(), 3);
  assert.equal(f.saved.profile, null);
  assert.deepEqual(f.saved.members, []);
  assert.deepEqual(f.saved.goals, []);
  assert.deepEqual(f.saved.audits, []);
  assert.deepEqual(f.briefs, []);
});
