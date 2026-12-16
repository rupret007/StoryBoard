import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { crossBandOutreach } = require('../dist/networking/cross-band-outreach.js');

function fixture(memberships) {
  const calls = [];
  const db = {
    artistMembership: { findMany: async (query) => { calls.push(['membership', query]); return memberships; } },
    approvalRequest: { findMany: async (query) => { calls.push(['approvals', query]); return [{ payload: { drafts: [{ message: { to: ' A@Example.com ' } }] } }]; } },
    networkTouch: { findMany: async () => [{ sentTo: 'b@example.com' }] },
    bookingAgentAction: { findMany: async (query) => { calls.push(['pitches', query]); return [{ targetEmail: 'c@example.com' }]; } },
    bookingCampaignRecipient: { findMany: async () => [{ campaign: { artistId: 'b' }, contact: { artistId: 'b', email: 'manual@example.com' } }, { campaign: { artistId: 'b' }, contact: { artistId: 'a', email: 'foreign@example.com' } }] },
    bookingCampaignDelivery: { findMany: async () => [{ recipient: { contact: { email: 'd@example.com', artistId: 'b' } } }] }
  };
  return { db, calls };
}
const now = new Date('2026-12-16T12:00:00Z');
test('no operator or current-band owner membership reveals nothing', async () => {
  const { db, calls } = fixture([{ artistId: 'b' }]);
  assert.deepEqual([...await crossBandOutreach(db, 'a', undefined, ['a@example.com'], now)], []);
  assert.equal(calls.length, 0);
  assert.deepEqual([...await crossBandOutreach(db, 'a', 'operator', ['a@example.com'], now)], []);
  assert.equal(calls.length, 1);
});
test('only matching candidate addresses are returned for owned siblings', async () => {
  const { db, calls } = fixture([{ artistId: 'a' }, { artistId: 'b' }]);
  const matches = await crossBandOutreach(db, 'a', 'operator', ['A@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'other@example.com'], now);
  assert.deepEqual([...matches].sort(), ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']);
  assert.deepEqual(calls[1][1].where.artistId, { in: ['b'] });
});
test('single-band owners do not query other outreach', async () => {
  const { db, calls } = fixture([{ artistId: 'a' }]);
  assert.equal((await crossBandOutreach(db, 'a', 'operator', ['a@example.com'], now)).size, 0);
  assert.equal(calls.length, 1);
});

test('open pitches have no age limit and sent activity uses a bounded window', async () => {
  const { db, calls } = fixture([{ artistId: 'a' }, { artistId: 'b' }]);
  await crossBandOutreach(db, 'a', 'operator', ['c@example.com'], now);
  const queries = calls.filter(([kind]) => kind === 'pitches').map(([, query]) => query.where);
  assert.deepEqual(queries[0].status, { in: ['drafted', 'approval_requested'] });
  assert.equal(queries[0].updatedAt, undefined);
  assert.equal(queries[1].status, 'sent');
  assert.equal(queries[1].updatedAt.gte.toISOString(), '2026-12-02T12:00:00.000Z');
});
test('campaign delivery never flags other recipients in a batch', async () => {
  const { db } = fixture([{ artistId: 'a' }, { artistId: 'b' }]);
  db.bookingCampaignDelivery.findMany = async () => [{
    approval: { payload: { drafts: [{ message: { to: 'unrelated@example.com' } }] } },
    recipient: { contact: { email: 'd@example.com', artistId: 'b' } }
  }];
  const matches = await crossBandOutreach(db, 'a', 'operator', ['unrelated@example.com', 'd@example.com'], now);
  assert.deepEqual([...matches], ['d@example.com']);
});

test('recent executed draft approvals remain visible without counting whole sent batches', async () => {
  const { db, calls } = fixture([{ artistId: 'a' }, { artistId: 'b' }]);
  await crossBandOutreach(db, 'a', 'operator', ['a@example.com'], now);
  const query = calls.find(([kind]) => kind === 'approvals')[1].where;
  assert.deepEqual(query.OR[1], {
    actionType: 'outbound_email_batch', status: 'executed',
    updatedAt: { gte: new Date('2026-12-02T12:00:00Z') }
  });
});

test('manual reports warn only for the matching sibling contact', async () => {
  const { db } = fixture([{ artistId: 'a' }, { artistId: 'b' }]);
  const matches = await crossBandOutreach(db, 'a', 'operator', ['manual@example.com', 'foreign@example.com'], now);
  assert.deepEqual([...matches], ['manual@example.com']);
});
