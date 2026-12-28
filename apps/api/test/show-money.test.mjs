import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const loadApi = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};
const [{ ShowMoneyService }, { ShowMoneyController }, data] = await Promise.all([
  loadApi("operations/show-money.service.js"),
  loadApi("operations/show-money.controller.js"),
  loadApi("operations/show-money-data.js")
]);

const NOW = new Date("2026-12-14T15:00:00.000Z");
const UPDATED = new Date("2026-12-13T10:00:00.000Z");
const actor = { actorLabel: "owner@example.test", actorOperatorId: "op-1" };

const showRow = (patch = {}) => ({
  id: "event-1", artistId: "band-a", type: "gig", status: "confirmed", title: "Lantern Room",
  startsAt: new Date("2026-12-20T20:00:00.000Z"), timezone: "America/Chicago", currency: "USD", updatedAt: UPDATED,
  guaranteeMinor: 50000, depositMinor: 25000, depositDueAt: new Date("2026-12-10T12:00:00.000Z"), balanceDueAt: null,
  dealType: "guarantee", doorSplitBasisPoints: null, expectedDoorGrossMinor: null, bonusMinor: null,
  agentCommissionBasisPoints: 1000, merchHouseCutBasisPoints: null,
  depositReceivedMinor: null, depositReceivedAt: null, balanceReceivedMinor: null, balanceReceivedAt: null,
  settlement: null,
  deals: [{ id: "deal-1", currency: "USD", offerAmountMinor: 40000, depositMinor: 1000, depositDueAt: null, balanceDueAt: null, buyerName: "Deal Buyer", buyerEmail: "buyer@example.test" }],
  expenses: [{ id: "x1", category: "gas", description: "Fuel", amountMinor: 4000, currency: "USD" }],
  tasks: [],
  merchSales: [],
  ...patch
});

/** Every model a send, approval or charge would go through. Touching one fails the test. */
const FORBIDDEN = ["approvalRequest", "workflowNotification", "bookingCampaign", "bookingCampaignDelivery", "telegramUrgentDedupe", "socialSendLog", "invoice", "paymentRecord", "stripeWebhookEvent", "integrationConnection"];

function harness({ row = showRow(), updateCount = 1 } = {}) {
  const calls = [];
  const record = (model, method, result) => async (args) => {
    calls.push({ model, method, args });
    return typeof result === "function" ? result(args) : result;
  };
  let current = row;
  const models = {
    bandEvent: {
      findFirst: record("bandEvent", "findFirst", (args) => (args.where.artistId === current.artistId && args.where.id === current.id ? current : null)),
      findFirstOrThrow: record("bandEvent", "findFirstOrThrow", {
        contact: null,
        venue: { name: "Lantern Room", addressLine: "1 Example Way", city: "Sampleton", region: null, primaryContact: { artistId: "band-b", fullName: "Other Band Booker", email: "other@example.test" } }
      }),
      findMany: record("bandEvent", "findMany", () => [current]),
      updateMany: record("bandEvent", "updateMany", (args) => {
        if (updateCount) current = { ...current, ...args.data };
        return { count: updateCount };
      })
    },
    bandMember: {
      findMany: record("bandMember", "findMany", [
        { id: "m1", name: "Avery", active: true, defaultSplitBasisPoints: null },
        { id: "m2", name: "Blake", active: true, defaultSplitBasisPoints: null }
      ]),
      updateMany: record("bandMember", "updateMany", { count: 1 })
    },
    artist: { findUniqueOrThrow: record("artist", "findUniqueOrThrow", { name: "The Paper Kites Club" }) },
    task: { updateMany: record("task", "updateMany", { count: 1 }) }
  };
  const client = new Proxy(models, {
    get(target, property) {
      if (property === "$transaction") return async (run) => run(client);
      if (FORBIDDEN.includes(property)) throw new Error(`money code touched ${String(property)}`);
      return target[property];
    }
  });
  const audits = [];
  const audit = { log: async (entry) => { audits.push(entry); } };
  return { service: new ShowMoneyService({ client }, audit), calls, audits };
}

const patchInput = (fields) => ({ expectedUpdatedAt: UPDATED.toISOString(), ...fields });
const artistOf = (call) => call.args.where?.artistId;

test("the summary computes deposit, profit and equal shares for this band's show", async () => {
  const { service, calls } = harness();
  const view = await service.summary("band-a", "event-1", NOW);
  assert.equal(view.summary.dealGrossMinor, 50000);
  assert.equal(view.summary.profitMinor, 50000 - 4000 - 5000);
  assert.equal(view.summary.deposit.status, "overdue");
  assert.deepEqual(view.payouts.payouts.map((row) => row.amountMinor), [20500, 20500]);
  assert.equal(view.canInvoice, true);
  assert.equal(view.event.updatedAt, UPDATED.toISOString());
  assert.ok(calls.every((call) => artistOf(call) === "band-a"), "every read is scoped to the band");
});

test("another band's operator gets not found for read, change and invoice draft", async () => {
  const { service, calls, audits } = harness({ updateCount: 0 });
  await assert.rejects(service.summary("band-b", "event-1", NOW), { status: 404 });
  await assert.rejects(service.patch("band-b", "event-1", patchInput({ dealType: "guarantee" }), actor, NOW), { status: 404 });
  await assert.rejects(service.invoiceDraft("band-b", "event-1", "invoice", NOW), { status: 404 });
  assert.equal(audits.length, 0);
  assert.ok(calls.every((call) => artistOf(call) === "band-b"));
});

test("a stale change is refused", async () => {
  const { service } = harness({ updateCount: 0 });
  await assert.rejects(service.patch("band-a", "event-1", patchInput({ bonusMinor: 100 }), actor, NOW), { status: 409 });
});

test("recording the full deposit completes only that deal's deposit task", async () => {
  const { service, calls, audits } = harness();
  await service.patch("band-a", "event-1", patchInput({ depositReceivedMinor: 25000, depositReceivedAt: "2026-12-14T12:00:00.000Z" }), actor, NOW);
  const [task] = calls.filter((call) => call.model === "task");
  assert.deepEqual(task.args.where, { artistId: "band-a", sourceKey: "deal-flow:deal-1:deposit", status: { not: "done" } });
  assert.deepEqual(audits.map((entry) => [entry.action, entry.metadata.fields]), [["event.money_updated", ["depositReceivedAt", "depositReceivedMinor"]]]);
  const update = calls.find((call) => call.method === "updateMany" && call.model === "bandEvent");
  assert.ok(update.args.data.depositReceivedAt instanceof Date);
  assert.deepEqual([update.args.where.artistId, update.args.where.type], ["band-a", "gig"]);
});

test("a part deposit leaves the task open", async () => {
  const { service, calls } = harness();
  await service.patch("band-a", "event-1", patchInput({ depositReceivedMinor: 100, depositReceivedAt: "2026-12-14T12:00:00.000Z" }), actor, NOW);
  assert.equal(calls.filter((call) => call.model === "task").length, 0);
});

test("only the accepted deal's finished deposit task settles the deposit", async () => {
  const status = async (sourceKey) => (await harness({ row: showRow({ tasks: [{ sourceKey }] }) }).service.summary("band-a", "event-1", NOW)).summary.deposit.status;
  assert.equal(await status("deal-flow:deal-1:deposit"), "settled");
  assert.equal(await status("deal-flow:deal-2:deposit"), "overdue");
});

test("the invoice draft bills the deal buyer and ignores another band's contact", async () => {
  const { service, calls } = harness();
  const draft = await service.invoiceDraft("band-a", "event-1", "invoice", NOW);
  assert.equal(draft.draft, true);
  assert.deepEqual([draft.billTo.name, draft.billTo.email], ["Deal Buyer", "buyer@example.test"]);
  assert.ok(!JSON.stringify(draft).includes("other@example.test"));
  assert.ok(calls.every((call) => ["findFirst", "findFirstOrThrow", "findUniqueOrThrow"].includes(call.method)), "drafting only reads");
  await assert.rejects(harness({ row: showRow({ status: "draft" }) }).service.invoiceDraft("band-a", "event-1", "invoice", NOW), { status: 400 });
});

test("shows fall back to the accepted deal only in the same currency", () => {
  const blank = showRow({ guaranteeMinor: null, depositMinor: null, depositDueAt: null });
  assert.equal(data.showMoneyInput(blank).plan.guaranteeMinor, 40000);
  assert.equal(data.showMoneyInput({ ...blank, currency: "CAD" }).plan.guaranteeMinor, null);
});

test("a show with several accepted deals says which one fills the blanks", () => {
  const [deal] = showRow().deals;
  const deals = [{ ...deal, title: "Late set" }, { ...deal, id: "deal-2", title: "Main stage" }];
  assert.equal(data.severalDealsNote(showRow()), null);
  assert.equal(data.severalDealsNote(showRow({ deals, guaranteeMinor: null })), "This show has 2 accepted deals. Anything not saved here comes from “Late set” only. Check that the guarantee and deposit cover them all.");
  assert.equal(data.severalDealsNote(showRow({ deals })), "This show has 2 accepted deals. Check that the guarantee and deposit cover them all.");
});

test("member shares must cover exactly the active members", async () => {
  const { service } = harness();
  await assert.rejects(service.setMemberShares("band-a", { shares: [{ bandMemberId: "m1", basisPoints: 10000 }] }, actor), { status: 400 });
  await assert.rejects(service.setMemberShares("band-a", { shares: [{ bandMemberId: "m1", basisPoints: 5000 }, { bandMemberId: "stranger", basisPoints: 5000 }] }, actor), { status: 400 });
  assert.deepEqual(await service.setMemberShares("band-a", { shares: [{ bandMemberId: "m1", basisPoints: 6000 }, { bandMemberId: "m2", basisPoints: 4000 }] }, actor), { ok: true });
});

function controller({ deny } = {}) {
  const seen = [];
  const money = new Proxy({}, { get: (_target, method) => async (...args) => { seen.push([method, ...args]); return { ok: true }; } });
  const guard = (name) => async () => { if (deny === name) throw Object.assign(new Error("denied"), { status: 403 }); };
  const roles = { assertMinRole: guard("member"), assertCanMutateWorkflow: guard("mutate"), assertOwner: guard("owner") };
  const membership = { resolveArtistId: async () => "band-a" };
  return { instance: new ShowMoneyController(money, membership, roles), seen };
}
const op = { id: "op-1", email: "owner@example.test" };
const req = {};

test("the controller validates input and enforces roles before the service runs", async () => {
  const open = controller();
  await assert.rejects(open.instance.rollup({ month: "2026-13" }, op, req), { status: 400 });
  await assert.rejects(open.instance.invoiceDraft("event-1", { kind: "send" }, op, req), { status: 400 });
  await assert.rejects(open.instance.patch("event-1", { expectedUpdatedAt: UPDATED.toISOString(), artistId: "band-b" }, op, req), { status: 400 });
  await assert.rejects(open.instance.patch("event-1", patchInput({ agentCommissionBasisPoints: 10001 }), op, req), { status: 400 });
  await assert.rejects(open.instance.memberShares({ shares: [{ bandMemberId: "m1", basisPoints: 9999 }] }, op, req), { status: 400 });
  assert.deepEqual(open.seen, []);
  await assert.rejects(controller({ deny: "mutate" }).instance.patch("event-1", patchInput({ bonusMinor: 1 }), op, req), { status: 403 });
  await assert.rejects(controller({ deny: "owner" }).instance.memberShares({}, op, req), { status: 403 });
  await assert.rejects(controller({ deny: "member" }).instance.invoiceDraft("event-1", {}, op, req), { status: 403 });
  const viewer = controller({ deny: "member" });
  await assert.rejects(viewer.instance.summary("event-1", op, req), { status: 403 });
  assert.deepEqual(viewer.seen, []);
  await open.instance.invoiceDraft("event-1", {}, op, req);
  assert.deepEqual(open.seen, [["invoiceDraft", "band-a", "event-1", "invoice"]]);
});

test("no money path calls fetch, an approval, a delivery, an invoice record or a payment", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("money code called fetch"); });
  const { service } = harness();
  await service.summary("band-a", "event-1", NOW);
  await service.invoiceDraft("band-a", "event-1", "invoice", NOW);
  await service.invoiceDraft("band-a", "event-1", "deposit_request", NOW);
  await service.rollup("band-a", "2026-12", NOW);
  await service.patch("band-a", "event-1", patchInput({ depositReceivedMinor: 25000, depositReceivedAt: NOW.toISOString() }), actor, NOW);
  await data.moneyOverdueRows({ bandEvent: { findMany: async () => [showRow()] } }, "band-a", NOW);
  assert.equal(fetch.mock.callCount(), 0);
});

test("money sources import no mail, chat, payment or approval client", () => {
  const root = join(dir, "..", "..", "..");
  const files = [
    "apps/api/src/operations/show-money.service.ts",
    "apps/api/src/operations/show-money.controller.ts",
    "apps/api/src/operations/show-money-data.ts",
    "packages/shared/src/show-money.ts",
    "packages/shared/src/show-invoice.ts",
    "packages/shared/src/money-overdue.ts"
  ];
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    assert.ok(imports.length, file);
    for (const path of imports) assert.doesNotMatch(path, /gmail|stripe|telegram|mail|smtp|integrations|approval|outbound|social/i, `${file} imports ${path}`);
    assert.doesNotMatch(source, /\bfetch\(|ApprovalsService|sendMessage|sendMail|payment_?link\s*:/i, file);
  }
});
