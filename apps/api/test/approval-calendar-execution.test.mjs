import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { mockAdapters } from "../src/integrations/adapters/mock/mock-adapters.ts";
import * as errors from "../../../packages/shared/src/operator-api-error.ts";

// Exercise the claim, provider call and finalization even in a fresh checkout
// without Nest, generated Prisma or dist. Supply only the collaborators they use.
function serviceMethods(file, firstMethod, dependencies) {
  const url = new URL(`../src/approvals/${file}.ts`, import.meta.url);
  const source = readFileSync(url, "utf8");
  const start = source.indexOf(firstMethod);
  assert.notEqual(start, -1, firstMethod);
  const body = stripTypeScriptTypes(`class Service { ${source.slice(start)}`, { mode: "transform" });
  return compileFunction(`${body}\nreturn new Service();`, [], {
    filename: url.pathname, contextExtensions: [dependencies]
  })();
}

test("Carry out with no Google Calendar refuses before claiming or confirming the request", async () => {
  const approval = {
    artistId: "band", id: "calendar", actionType: "calendar_hold_batch", status: "approved",
    executionState: "none", executionClaimId: null, executionAttemptedAt: null,
    payload: { holds: [{ title: "Friday show", kind: "confirmed", start: "2031-02-15T02:00:00Z", end: "2031-02-15T05:00:00Z" }] }
  };
  const before = structuredClone(approval);
  const recorded = [];
  const client = {
    $transaction: async work => work(client),
    approvalRequest: {
      findFirst: async () => approval,
      updateMany: async ({ data }) => { Object.assign(approval, data); return { count: 1 }; },
      update: async ({ data }) => Object.assign(approval, data)
    },
    auditEvent: { create: async ({ data }) => recorded.push(data.action) }
  };
  const service = serviceMethods("approvals.service", "private notifyDecision(", {
    ...errors, BadRequestException: class extends Error {}, ApprovalStatus: { executed: "executed", failed: "failed" },
    AuditSeverity: {}, guarded: () => false, currentRequestIsDevBypass: () => false,
    assertIntegrationsNotPaused: async () => {}, expireChangedNetworkIdentity: async () => false,
    assertNetworkDraftStillSendable: async () => null, isRecord: value => !!value && typeof value === "object",
    parseCalendarHolds: payload => payload.holds, gmailAction: () => false
  });
  Object.assign(service, {
    prisma: { client }, execution: serviceMethods("approval-execution.service", "claim(tx:", { randomUUID }),
    registryResolver: { resolveForArtist: async () => mockAdapters },
    audit: { log: async entry => recorded.push(entry.action) },
    storyboardQueue: { enqueueApprovalNotify: async entry => recorded.push(entry.event) }
  });

  const result = await service.runExecution(approval, "owner", {
    actorOperatorId: "owner", dryRun: false, record: async () => recorded.push("execute")
  }).catch(error => error);
  assert.equal(approval.status, "approved", `Disconnected calendar returned ${approval.status} / ${approval.executionState}`);
  assert.match(result.message, /No Google Calendar is connected.*private calendar link on Shows/);
  assert.deepEqual(approval, before);
  assert.deepEqual(recorded, []);
});
