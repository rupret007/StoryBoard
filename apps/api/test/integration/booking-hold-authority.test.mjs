import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import db from "../../dist/lib/prisma.js";
import booking from "../../dist/booking-agent/booking-agent.service.js";
import audit from "../../dist/audit/audit.service.js";

const day = "2031-06-21";
const now = new Date("2031-06-02T16:00:00Z");
const address = "booking@example.test";

async function heldShow(t, kind) {
  process.env.DATABASE_URL = requireTestDatabaseUrl();
  const client = db.createPrismaClient();
  const artistId = randomUUID();
  const other = randomUUID();
  const operatorId = randomUUID();
  const extraId = randomUUID();
  const membership = { artistId, operatorId };
  t.after(async () => {
    try {
      const where = { artistId: { in: [artistId, other] } };
      await client.auditEvent.deleteMany({ where });
      await client.bandEvent.deleteMany({ where });
      await client.artist.deleteMany({ where: { id: where.artistId } });
      await client.operator.deleteMany({ where: { id: { in: [operatorId, extraId] } } });
    } finally {
      await client.$disconnect();
    }
  });
  const owner = await client.operator.create({ data: { id: operatorId, email: operatorId + "@example.test" } });
  for (const id of [artistId, other]) {
    await client.artist.create({ data: { id, slug: id, name: "Sample Act" } });
    await client.artistMembership.create({ data: { artistId: id, operatorId, role: "owner" } });
  }
  const prisma = { client };
  const agent = new booking.BookingAgentService(prisma, new audit.AuditService(prisma), {}, {}, { mode: "mock" });
  await agent.changeSettings(artistId, owner, { enabled: true, autonomyLevel: "auto_within_limits" });
  await agent.setKillSwitch(artistId, owner, false);
  const contact = await client.contact.create({ data: { artistId, fullName: "Sample Buyer", email: address } });
  const opportunity = await client.bookingOpportunity.create({ data: {
    artistId, title: "Sample venue", stage: "hold", targetDate: new Date(day), proposedFeeMinor: 50000
  } });
  const prospect = await client.bookingProspect.create({ data: {
    artistId, name: "Sample venue", kind: "venue", status: "qualified", city: "Tulsa",
    opportunityId: opportunity.id, contactId: contact.id
  } });
  const action = await client.bookingAgentAction.create({ data: {
    artistId, kind: "first_pitch", prospectId: prospect.id, venueKey: prospect.id, targetEmail: address,
    status: "sent", decision: "send", reasons: [], subject: "Opening slot", body: "Can we open?",
    providerThreadId: "sample", idempotencyKey: "initial"
  } });
  const thread = { artistId, actionId: action.id, fromEmail: address, subject: "Re: Opening slot",
    threadId: "sample", confidence: 1, extractedDates: [day] };
  const source = await client.bookingAgentReply.create({ data: {
    ...thread, providerMessageId: "offer", status: "auto_answered", classification: "offered_date",
    snippet: "Can you open?", receivedAt: new Date("2031-06-02T14:00Z")
  } });
  const event = await client.bandEvent.create({ data: {
    artistId, title: "Tulsa support", type: "gig", opportunityId: opportunity.id, status: "hold",
    timezone: "America/Chicago", startsAt: new Date(day + "T23:00Z"), bookingAgentHoldReplyId: source.id,
    createdAt: new Date("2031-06-02T15:00Z")
  } });
  const snippet = kind === "yes" ? "Yes, confirmed for " + day : "No.";
  const reply = await client.bookingAgentReply.create({ data: {
    ...thread, providerMessageId: "answer", status: "pending_negotiation", classification: kind,
    snippet, receivedAt: now, affirmativeLine: kind === "yes" ? snippet : null
  } });
  const snapshot = async () => {
    const current = await client.bookingAgentReply.findUniqueOrThrow({ where: { id: reply.id } });
    assert.equal(current.snippet, snippet);
    return {
      gig: (await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } })).status,
      booking: (await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } })).stage,
      reply: current.status,
      reviews: await client.task.count({ where: { artistId, sourceKey: "booking_agent_reply:" + reply.id } })
    };
  };
  return { artistId, other, extraId, agent, prisma, client, owner, membership, opportunity, event, reply, snapshot,
    run: () => agent.negotiate(artistId, { now }) };
}

const review = { gig: "hold", booking: "hold", reply: "escalated", reviews: 1 };

for (const kind of ["yes", "no"]) {
  test("only one decision on a current owner's hold for " + kind, async t => {
    const f = await heldShow(t, kind);
    // An independent pause on messaging channels is not the Booking Agent kill switch.
    await f.client.bandAutomationSettings.create({ data: { artistId: f.artistId, pausedAll: true } });
    await Promise.all([f.run(), f.run()]);
    assert.deepEqual(await f.snapshot(), kind === "yes"
      ? { gig: "confirmed", booking: "confirmed", reply: "confirmed", reviews: 0 }
      : { gig: "cancelled", booking: "closed", reply: "hold_released", reviews: 0 });
    assert.equal(await f.client.auditEvent.count({ where: { artistId: f.artistId,
      action: kind === "yes" ? "show_confirmed" : "hold_released" } }), 1);
  });

  for (const reason of ["removed", "demoted", "missing"]) {
    test(reason + " authority preserves the hold and source for " + kind, async t => {
      const f = await heldShow(t, kind);
      const { client, artistId, membership } = f;
      if (reason === "removed") await client.artistMembership.deleteMany({ where: membership });
      if (reason === "demoted") await client.artistMembership.updateMany({ where: membership, data: { role: "member" } });
      if (reason === "missing") await client.bookingAgentSettings.update({ where: { artistId }, data: { updatedByOperatorId: null } });
      assert.equal(await client.artistMembership.count({ where: { operatorId: membership.operatorId, role: "owner" } }), reason === "missing" ? 2 : 1);
      await Promise.all([f.run(), f.run()]);
      assert.deepEqual(await f.snapshot(), review);
      assert.equal(await client.auditEvent.count({ where: { artistId, action: { in: ["show_confirmed", "hold_released"] } } }), 0);
    });
  }
}

test("a member may stop the agent and only a current owner can restore it", async t => {
  const f = await heldShow(t, "yes");
  const { client, artistId, membership, owner, agent } = f;
  await client.artistMembership.updateMany({ where: membership, data: { role: "member" } });
  await agent.setKillSwitch(artistId, owner, true);
  await f.run();
  assert.deepEqual(await f.snapshot(), { gig: "hold", booking: "hold", reply: "pending_negotiation", reviews: 0 });
  // Simulate losing the role between a controller check and the service transaction.
  await assert.rejects(agent.setKillSwitch(artistId, owner, false), { status: 403 });
  await assert.rejects(agent.changeSettings(artistId, owner, { dailySendCap: 2 }), { status: 403 });
  assert.equal((await agent.settings(artistId)).killSwitchEngaged, true);
});

test("reviewed stale replies stay put after the owner explicitly restores authority", async t => {
  const f = await heldShow(t, "no");
  const { client, artistId, agent, owner } = f;
  await client.bookingAgentSettings.update({ where: { artistId }, data: { updatedByOperatorId: null } });
  await f.run();
  assert.deepEqual(await f.snapshot(), review);
  await agent.setKillSwitch(artistId, owner, true);
  await agent.setKillSwitch(artistId, owner, false);
  await f.run();
  assert.deepEqual(await f.snapshot(), review);
  const stored = await client.bookingAgentSettings.findUniqueOrThrow({ where: { artistId } });
  assert.equal(stored.updatedByOperatorId, owner.id);
  assert.equal("updatedByOperatorId" in await agent.settings(artistId), false);
});

test("the disabled agent never acts on the pending reply", async t => {
  const f = await heldShow(t, "no");
  await f.agent.changeSettings(f.artistId, f.owner, { enabled: false });
  await f.run();
  assert.deepEqual(await f.snapshot(), { gig: "hold", booking: "hold", reply: "pending_negotiation", reviews: 0 });
});

test("the owner's membership stays locked through the calendar write only for the selected band", async t => {
  const f = await heldShow(t, "yes");
  const { client, artistId, other, membership } = f;
  const lock = id => client.$queryRaw`SELECT id FROM "ArtistMembership"
    WHERE "artistId" = ${id} AND "operatorId" = ${membership.operatorId} FOR UPDATE NOWAIT`;
  let checked = false;
  f.prisma.client = client.$extends({ query: { bandEvent: {
    async update({ args, query }) {
      await assert.rejects(async () => lock(artistId), /55P03|could not obtain lock/i);
      assert.equal((await lock(other)).length, 1);
      checked = true;
      return query(args);
    }
  } } });
  await f.run();
  assert.equal(checked, true);
  assert.equal((await lock(artistId)).length, 1);
  assert.equal((await f.snapshot()).gig, "confirmed");
});

test("a different operator cannot use an open owner tab after losing access", async t => {
  const f = await heldShow(t, "no");
  const actor = await f.client.operator.create({ data: { id: f.extraId, email: f.extraId + "@example.test" } });
  const membership = { artistId: f.artistId, operatorId: actor.id };
  await f.client.artistMembership.create({ data: { ...membership, role: "owner" } });
  await f.client.artistMembership.deleteMany({ where: membership });
  await assert.rejects(f.agent.negotiate(f.artistId, { now }, actor), { status: 403 });
  assert.deepEqual(await f.snapshot(), { ...review, reply: "pending_negotiation", reviews: 0 });
});

test("a fresh membership cannot revive an older permission from the same login", async t => {
  const f = await heldShow(t, "yes");
  await f.client.artistMembership.deleteMany({ where: f.membership });
  await f.client.artistMembership.create({ data: { ...f.membership, role: "owner", createdAt: new Date("2031-06-01") } });
  await f.run();
  assert.deepEqual(await f.snapshot(), review);
});

for (const change of ["sender", "date", "suppression", "ambiguous"]) {
  test("preserve the date after a change in " + change, async t => {
    const f = await heldShow(t, "yes");
    const { client, artistId, reply } = f;
    if (change === "sender" || change === "ambiguous") await client.bookingAgentReply.update({
      where: { id: reply.id }, data: change === "sender" ? { fromEmail: "other@example.test" } : { affirmativeLine: null }
    });
    if (change === "date") await client.bookingOpportunity.update({
      where: { id: f.opportunity.id }, data: { targetDate: new Date("2031-06-22") }
    });
    if (change === "suppression") await client.bookingOptOut.create({ data: { artistId, value: address, kind: "email", source: "manual" } });
    await f.run();
    assert.deepEqual(await f.snapshot(), change === "suppression" ? { ...review, reply: "ignored", reviews: 0 } : review);
  });
}

test("contradictory pending answers on the same thread require review before changing the date", async t => {
  const f = await heldShow(t, "yes");
  const { client, artistId, reply } = f;
  await client.bookingAgentReply.create({ data: {
    artistId, providerMessageId: "conflicting-answer", threadId: reply.threadId, actionId: reply.actionId,
    fromEmail: address, subject: reply.subject, snippet: "No.", receivedAt: now, classification: "no",
    confidence: 1, extractedDates: [day], status: "pending_negotiation"
  } });
  await Promise.all([f.run(), f.run()]);
  assert.deepEqual(await f.snapshot(), review);
  assert.equal(await client.bookingAgentReply.count({ where: { artistId, status: "escalated" } }), 2);
});

test("the hold excerpt is only available to the current owner of this band for these reviews", async t => {
  const f = await heldShow(t, "yes");
  const { client, artistId, membership, owner, agent } = f;
  await client.bookingAgentSettings.update({ where: { artistId }, data: { updatedByOperatorId: null } });
  await f.run();
  const read = (operatorId, isOwner = true) => agent.replies(artistId, 1, 20, operatorId, isOwner);
  const own = await read(owner.id);
  const answer = own.replies.find(r => r.id === f.reply.id);
  assert.equal(answer.reviewExcerpt, f.reply.snippet);
  assert.equal(answer.opportunityId, f.opportunity.id);
  assert.ok(answer.taskId);
  assert.ok(own.replies.every(r => !("snippet" in r) && (r.id === answer.id || !r.reviewExcerpt)));
  for (const role of ["member", "viewer"]) {
    await client.artistMembership.updateMany({ where: membership, data: { role } });
    for (const cachedOwner of [true, false]) {
      const response = await read(owner.id, cachedOwner);
      assert.equal(response.replies.length, cachedOwner ? 0 : 2);
      assert.ok(!JSON.stringify(response).includes(f.reply.snippet));
      assert.ok(response.replies.every(r => !r.reviewExcerpt));
    }
  }
  await client.artistMembership.deleteMany({ where: membership });
  assert.equal((await read(owner.id)).replies.length, 0);
  assert.deepEqual(await f.snapshot(), review);
});

for (const kind of ["yes", "no"]) {
  test("a separate conversation with the same buyer cannot settle the original hold for " + kind, async t => {
    const f = await heldShow(t, kind);
    const { client, artistId, reply } = f;
    const pitch = await client.bookingAgentAction.findUniqueOrThrow({ where: { id: reply.actionId } });
    const second = await client.bookingAgentAction.create({ data: {
      artistId, kind: "follow_up", prospectId: pitch.prospectId, venueKey: pitch.venueKey,
      targetEmail: address, status: "sent", decision: "send", reasons: [], subject: "Another opening",
      body: "Could we open?", providerThreadId: "different", idempotencyKey: "different"
    } });
    await client.bookingAgentReply.update({ where: { id: reply.id },
      data: { threadId: "different", actionId: second.id } });
    await f.run();
    assert.deepEqual(await f.snapshot(), review);
    assert.equal((await client.bookingProspect.findUniqueOrThrow({ where: { id: pitch.prospectId } })).status, "qualified");
    const item = (await f.agent.replies(artistId, 1, 20, f.owner.id, true)).replies.find(row => row.id === reply.id);
    assert.equal(item.escalationReason, "hold_thread_changed");
    assert.equal(item.reviewExcerpt, reply.snippet);
    assert.ok(item.taskId);
  });
}

test("an additional answer cannot bypass review of a conflicting thread", async t => {
  const f = await heldShow(t, "yes");
  const { client, artistId, reply } = f;
  const answer = { artistId, threadId: reply.threadId, actionId: reply.actionId, fromEmail: address,
    subject: reply.subject, confidence: 1, extractedDates: [day], status: "pending_negotiation" };
  await client.bookingAgentReply.create({ data: {
    ...answer, providerMessageId: "decline", classification: "no", snippet: "No.", receivedAt: now
  } });
  await f.run();
  assert.deepEqual(await f.snapshot(), review);
  const later = await client.bookingAgentReply.create({ data: {
    ...answer, providerMessageId: "late", classification: "yes", snippet: reply.snippet,
    affirmativeLine: reply.affirmativeLine, receivedAt: new Date(now.getTime() + 1000)
  } });
  await Promise.all([f.run(), f.run()]);
  assert.deepEqual(await f.snapshot(), review);
  assert.equal((await client.bookingAgentReply.findUniqueOrThrow({ where: { id: later.id } })).escalationReason, "conflicting_hold_replies");
  assert.equal(await client.task.count({ where: { artistId, sourceKey: "booking_agent_reply:" + later.id } }), 1);
});
