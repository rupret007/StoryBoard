import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import merchModule from "../dist/operations/merch.service.js";
import operationsModule from "../dist/operations/operations.service.js";

const { MerchService, isLowStock, merchItemCreate, merchItemPatch } = merchModule;
const { OperationsService } = operationsModule;
const artistId = "test-band";
const actor = { id: "test-owner", email: "owner@example.com" };
const status = (expected) => (error) => error.getStatus() === expected;

test("low stock includes equality and only applies to active items with a threshold", () => {
  const item = { active: true, onHand: 3, lowStockAt: 3 };
  assert.equal(isLowStock(item), true);
  assert.equal(isLowStock({ ...item, onHand: 4 }), false);
  assert.equal(isLowStock({ ...item, onHand: 0, lowStockAt: null }), false);
  assert.equal(isLowStock({ ...item, active: false }), false);
});

test("merch threshold validates on create and patch, and patch can preserve or clear it", async () => {
  const input = { name: "Example Tee", priceMinor: 1500, onHand: 3 };
  for (const value of [-1, 100001, 0.5, "3"]) {
    assert.equal(merchItemCreate.safeParse({ ...input, lowStockAt: value }).success, false);
    assert.equal(merchItemPatch.safeParse({ lowStockAt: value }).success, false);
  }
  assert.equal(merchItemCreate.safeParse({ ...input, lowStockAt: null }).success, false);
  assert.equal(merchItemCreate.parse(input).lowStockAt, undefined);
  assert.equal(merchItemCreate.parse({ ...input, lowStockAt: 100000 }).lowStockAt, 100000);

  let item;
  const auditedThresholds = [];
  const tx = { merchItem: {
    findFirst: async ({ where }) => where.id === item?.id ? item : null,
    create: async ({ data }) => (item = { ...data, id: "example-tee" }),
    update: async ({ where, data }) => {
      assert.deepEqual(where, { artistId, id: item.id });
      return (item = { ...item, ...data });
    }
  } };
  const service = new MerchService({ client: { $transaction: (work) => work(tx) } }, {
    log: async ({ metadata }) => auditedThresholds.push(metadata.lowStockAt)
  });
  const created = await service.createItem(artistId, merchItemCreate.parse({ ...input, lowStockAt: 3 }), actor);
  const patch = (data) => service.patchItem(artistId, created.id, merchItemPatch.parse(data), actor);
  assert.equal(created.lowStock, true);
  assert.equal((await patch({ onHand: 4 })).lowStockAt, 3);
  assert.equal((await patch({ lowStockAt: 0 })).lowStockAt, 0);
  const cleared = await patch({ lowStockAt: null });
  assert.equal(cleared.lowStockAt, null);
  assert.equal(cleared.lowStock, false);
  assert.deepEqual(auditedThresholds, [3, 3, 0, null]);
});

test("settlement merch totals use sale prices and omit all totals if any currency differs", async () => {
  const item = { name: "Example Tee", variant: "M", currency: "USD" };
  const sale = { itemId: "example-tee", quantity: 2, unitPriceMinor: 1500, item };
  const rows = [
    { id: "matching", currency: "USD", merchAppliedMinor: 2000, event: { id: "example-show", merchSales: [sale, { ...sale, quantity: 1, unitPriceMinor: 2000 }] } },
    { id: "mixed", currency: "USD", merchAppliedMinor: 0, event: { id: "second-show", merchSales: [sale, { ...sale, item: { ...item, currency: "CAD" } }] } },
    { id: "empty", currency: "CAD", status: "finalized", merchAppliedMinor: 0, event: { id: "third-show", merchSales: [] } }
  ];
  const operations = new OperationsService({ client: { settlement: { findMany: async ({ where, include }) => {
    assert.deepEqual(where, { artistId });
    assert.deepEqual(include.event.include.merchSales.where, { artistId, item: { artistId } });
    return rows;
  } } } });
  const [matching, mixed, empty] = await operations.settlements(artistId);
  assert.deepEqual(matching.event, { id: "example-show" });
  assert.deepEqual(matching.merch, {
    grossMinor: 5000, units: 3, appliedMinor: 2000, pendingMinor: 3000,
    byItem: [{ itemId: "example-tee", name: "Example Tee", variant: "M", grossMinor: 5000, units: 3 }]
  });
  assert.deepEqual(mixed.merch, { mismatchedCurrency: true });
  assert.deepEqual(empty.merch, { grossMinor: 0, units: 0, appliedMinor: 0, pendingMinor: 0, byItem: [] });
});

test("a sale captures the price, decrements stock and can be undone once", async () => {
  const item = { id: "example-tee", name: "Example Tee", variant: null, active: true, onHand: 10, priceMinor: 1500 };
  const eventId = "example-show";
  const audit = [];
  let sale = null;
  const tx = {
    bandEvent: { findFirst: async ({ where }) => where.artistId === artistId && where.id === eventId ? { id: eventId } : null },
    merchItem: {
      findFirst: async ({ where }) => where.artistId === artistId && where.id === item.id ? item : null,
      updateManyAndReturn: async ({ where, data }) => {
        assert.equal(where.artistId, artistId);
        assert.equal(where.id, item.id);
        if (item.active !== where.active || item.onHand < where.onHand.gte) return [];
        item.onHand -= data.onHand.decrement;
        return [{ ...item }];
      },
      updateMany: async ({ where, data }) => {
        assert.equal(where.artistId, artistId);
        assert.equal(where.id, item.id);
        item.onHand += data.onHand.increment;
        return { count: 1 };
      }
    },
    merchSale: {
      create: async ({ data }) => (sale = { id: "example-sale", ...data }),
      findFirst: async ({ where }) => where.artistId === artistId && where.id === sale?.id ? sale : null,
      findMany: async ({ where }) => where.artistId === artistId && where.eventId === sale?.eventId
        ? [{ ...sale, item: { name: item.name, variant: item.variant } }] : [],
      deleteMany: async ({ where }) => {
        assert.deepEqual(where, { artistId, id: sale.id });
        sale = null;
        return { count: 1 };
      }
    }
  };
  const service = new MerchService({ client: { ...tx, $transaction: (fn) => fn(tx) } }, {
    log: async (entry, client) => { assert.equal(client, tx); audit.push(entry.action); }
  });
  const recorded = await service.recordSale(artistId, { itemId: item.id, eventId, quantity: 2 }, actor);
  assert.equal(item.onHand, 8);
  await assert.rejects(() => service.recordSale(artistId, { itemId: item.id, quantity: 9 }, actor), status(409));
  assert.equal(item.onHand, 8);
  item.priceMinor = 2000;
  assert.equal(recorded.unitPriceMinor, 1500);
  assert.deepEqual(await service.summary(artistId, eventId), {
    units: 2, grossMinor: 3000, currency: "USD",
    byItem: [{ itemId: item.id, name: item.name, variant: null, units: 2, grossMinor: 3000 }]
  });
  await service.undoSale(artistId, recorded.id, actor);
  await assert.rejects(() => service.undoSale(artistId, recorded.id, actor), status(404));
  assert.equal(item.onHand, 10);
  assert.deepEqual(audit, ["merch.sale_recorded", "merch.sale_undone"]);
});

test("item names are unique per band and null and blank variants share one slot", async () => {
  const tx = { merchItem: { findFirst: async ({ where }) => {
    assert.equal(where.artistId, artistId);
    assert.equal(where.name, "Example Tee");
    assert.deepEqual(where.OR, [{ variant: null }, { variant: "" }]);
    return { id: "existing-tee" };
  } } };
  const service = new MerchService({ client: { $transaction: (fn, options) => {
    assert.equal(options.isolationLevel, "Serializable");
    return fn(tx);
  } } });
  await assert.rejects(() => service.createItem(artistId, { name: "Example Tee", variant: "", priceMinor: 1500 }, actor), status(409));
});
