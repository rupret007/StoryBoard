import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";

const require = createRequire(import.meta.url);
const OperationsService = loadOperationsService();

function loadOperationsService() {
  if (existsSync(new URL("../dist/operations/operations.service.js", import.meta.url))) {
    require("reflect-metadata");
    return require("../dist/operations/operations.service.js").OperationsService;
  }
  // As in event-patch-retry, run the service before Nest and Prisma are built, too.
  const file = new URL("../src/operations/operations.service.ts", import.meta.url);
  const source = readFileSync(file, "utf8");
  const body = source.slice(source.indexOf("function isRecord")).replace("@Injectable()", "").replace("export class", "class");
  return compileFunction(`${stripTypeScriptTypes(body, { mode: "transform" })}\nreturn OperationsService;`, [], {
    filename: file.pathname,
    contextExtensions: [{
      ...require("@nestjs/common"),
      ...require("../src/lib/aborted-serialization.ts"),
      ...require("../../../packages/shared/src/setlist-summary.ts"),
      ...require("../../../packages/shared/src/time-off-summary.ts"),
      ruleDates: row => ({ ...row, startsOn: row.startsOn.toISOString().slice(0, 10) })
    }]
  })();
}

const version = new Date("2031-05-10T00:00:00Z");
const saves = {
  setlist: api => api.patchSetlist("band", "list", {
    expectedUpdatedAt: version.toISOString(), name: "Friday"
  }, "Member", "operator"),
  "recurring time off": api => api.addTimeOffRule("band", {
    bandMemberId: "member", startsOn: "2031-05-10", frequency: "weekly", weekday: 5
  }, "Member", "operator")
};

function fixture(abort) {
  const audits = [];
  let attempts = 0;
  const client = {
    async $transaction(work, options) {
      assert.equal(options.isolationLevel, "Serializable");
      attempts++;
      const tx = {
        audits: [],
        setlist: {
          findFirst: async () => ({ updatedAt: version }),
          updateMany: async () => ({ count: 1 }),
          findUniqueOrThrow: async () => ({ id: "list", items: [] })
        },
        bandMember: { findFirst: async () => ({ name: "Drummer" }) },
        memberUnavailabilityRule: {
          count: async () => 0,
          create: async ({ data }) => ({ ...data, id: "rule" })
        }
      };
      const result = await work(tx);
      // COMMIT aborts after the write and audit. Only a fresh transaction can succeed.
      if (attempts === 1) throw abort;
      audits.push(...tx.audits);
      return result;
    }
  };
  const api = new OperationsService({ client }, { log: async (entry, tx) => tx.audits.push(entry) });
  return { api, audits, attempts: () => attempts };
}

for (const [record, save] of Object.entries(saves)) {
  for (const [code, abort] of [
    ["P2034", { code: "P2034" }],
    ["40001", { name: "DriverAdapterError", cause: { originalCode: "40001", kind: "TransactionWriteConflict" } }]
  ]) {
    test(`${record} saves after ${code} without reporting a change`, async () => {
      const { api, audits, attempts } = fixture(abort);
      const receipt = await save(api);
      assert.equal(attempts(), 2);
      assert.deepEqual(audits.map(entry => entry.aggregateId), [receipt.id]);
    });
  }

  test(`${record} does not repeat a save if the commit outcome is unknown`, async () => {
    const error = new Error("Connection lost at commit");
    const { api, attempts } = fixture(error);
    await assert.rejects(save(api), e => e === error);
    assert.equal(attempts(), 1);
  });
}
