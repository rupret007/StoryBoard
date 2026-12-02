import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import merchModule from "../dist/operations/merch.service.js";

const { MerchService } = merchModule;
const artistId = "test-band";
const actor = { id: "test-owner", email: "owner@example.com" };
const status = (expected) => (error) => error.getStatus() === expected;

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
