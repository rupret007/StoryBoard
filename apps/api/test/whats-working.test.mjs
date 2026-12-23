import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import learningMod from "../dist/booking/outcome-learning.js";
import serviceMod from "../dist/booking/outcome-learning.service.js";
import todayMod from "../dist/manager-today/manager-today.service.js";

const { loadWhatsWorking } = learningMod;
const { OutcomeLearningService } = serviceMod;
const { ManagerTodayService } = todayMod;

const sentAt = new Date("2026-11-03T15:00:00Z"); // a Tuesday morning in America/Chicago

/** One fictional delivery row as the Prisma select returns it. */
function delivery(band, index, { kind = "venue", capacity = 120, stage = "outreach", event = null, replied = false, opportunity = true } = {}) {
  return {
    band,
    id: `${band}-d${index}`,
    sentAt, status: "sent", providerMessageId: "message-" + index,
    approval: {
      artistId: band, status: "executed", actionType: "outbound_email_send_batch",
      payload: {
        campaign: { campaignId: "push", deliveryMode: "send_on_execution", recipients: [{ recipientId: band + "-r" + index }] },
        drafts: [{ message: { to: "buyer@club.live" } }],
        executionResult: { gmailMode: "real", sent: [{ status: "sent", recipientId: band + "-r" + index, messageId: "message-" + index }] }
      }
    },
    recipient: {
      id: `${band}-r${index}`,
      campaign: { id: "push", subjectTemplate: "Example Band for a Friday", bodyTemplate: "Hello from Example Band." },
      prospect: { kind, venue: { capacity } },
      opportunity: opportunity ? { id: `${band}-o${index}`, stage, event: event ? { status: event } : null } : null,
      replies: replied ? [{ band, receivedAt: new Date(+sentAt + 86_400_000), intent: "interested" }] : []
    }
  };
}

// The band key belongs to the fixture and is absent from the database projection.
function selectedDelivery(row) {
  const result = { ...row };
  delete result.band;
  return result;
}

/**
 * A fake Prisma client holding two bands' rows. It filters by `artistId` the
 * way Postgres would and records every query so the test can check scoping.
 */
function fakeDb(deliveries, audits) {
  const calls = [];
  return {
    calls,
    managerSettings: { findUnique: async ({ where }) => { calls.push(["managerSettings", where]); return { timezone: "America/Chicago" }; } },
    bookingCampaignDelivery: {
      findMany: async (args) => {
        calls.push(["bookingCampaignDelivery", args.where, args.select.recipient.select.replies.where]);
        return deliveries.filter((row) => row.band === args.where.artistId).map((row) => ({
          ...selectedDelivery(row),
          recipient: { ...row.recipient, replies: row.recipient.replies.filter((reply) => reply.band === args.select.recipient.select.replies.where.artistId) }
        }));
      }
    },
    auditEvent: {
      findMany: async (args) => {
        calls.push(["auditEvent", args.where]);
        const ids = new Set(args.where.aggregateId.in);
        return audits.filter((row) => row.artistId === args.where.artistId && ids.has(row.aggregateId)).map((row) => ({ aggregateId: row.aggregateId }));
      }
    }
  };
}

function twoBands() {
  const a = [
    // 12 small-room pitches: 8 replies, 4 ever held (2 released back to offer, found only in the audit log), 2 shows.
    ...Array.from({ length: 12 }, (_, i) => delivery("band-a", i, {
      replied: i < 8,
      stage: i < 2 ? "confirmed" : i < 4 ? "offer" : "outreach",
      event: i < 2 ? "confirmed" : null
    })),
    delivery("band-a", 99, { opportunity: false })
  ];
  // Band B has many more pitches, all held and booked; none of them may leak into band A.
  const b = Array.from({ length: 40 }, (_, i) => delivery("band-b", i, { replied: true, stage: "confirmed", event: "completed" }));
  const audits = [
    { artistId: "band-a", aggregateId: "band-a-o2" },
    { artistId: "band-a", aggregateId: "band-a-o3" },
    // Same opportunity id shape under another band: must not count for band A.
    { artistId: "band-b", aggregateId: "band-a-o4" }
  ];
  return fakeDb([...a, ...b], audits);
}

test("every query is scoped to the band, and another band's rows never count", async () => {
  const db = twoBands();
  const snapshot = await loadWhatsWorking(db, "band-a", "America/Chicago");
  assert.equal(snapshot.pitches, 13);
  for (const [model, where, replyWhere] of db.calls) {
    assert.equal(where.artistId, "band-a", model);
    if (replyWhere) assert.equal(replyWhere.artistId, "band-a", "replies are scoped too");
  }
  const audit = db.calls.find(([model]) => model === "auditEvent")[1];
  assert.deepEqual(audit.aggregateId.in, ["band-a-o10", "band-a-o11", "band-a-o2", "band-a-o3", "band-a-o4", "band-a-o5", "band-a-o6", "band-a-o7", "band-a-o8", "band-a-o9"],
    "only bookings whose current stage cannot tell are looked up");
  assert.deepEqual(audit.OR.map((row) => [row.aggregateType, row.action]), [
    ["BookingOpportunity", "booking.hold_placed"], ["BookingOpportunity", "booking.stage_changed"], ["booking_agent", "hold_placed"]
  ]);
  const [reply, hold, show] = snapshot.overall.steps;
  assert.deepEqual([reply.tries, reply.reached], [13, 8]);
  assert.equal(hold.reached, null, "8 replies is below the minimum, so no claim");
  assert.equal(hold.tries, 8);
  assert.equal(show.tries, 4, "two released holds are found in the audit log; band B's audit row is not");
  assert.equal(snapshot.overall.pitchToShow.text, "Pitches that became a show: 2 of 13, 15% (likely 4% to 42%).");
  assert.equal(JSON.stringify(snapshot).includes("band-b"), false);
  assert.equal(snapshot.truncated, false);
});

test("a band with no pitches makes no claim and skips the audit lookup", async () => {
  const db = fakeDb([], []);
  const snapshot = await loadWhatsWorking(db, "band-empty", "UTC");
  assert.equal(snapshot.summary, "Not enough data yet: 0 pitches sent so far. A rate shows after 10.");
  assert.equal(db.calls.some(([model]) => model === "auditEvent"), false);
});

test("the services echo the band and read only; Today's service delegates without new dependencies", async () => {
  const db = twoBands();
  const prisma = { client: db };
  const now = new Date("2026-12-13T12:00:00Z");
  const direct = await new OutcomeLearningService(prisma).whatsWorking("band-a", now);
  assert.equal(direct.artistId, "band-a");
  assert.equal(direct.timezone, "America/Chicago");
  assert.equal(direct.generatedAt, now.toISOString());
  assert.deepEqual(db.calls.find(([model]) => model === "managerSettings")[1], { artistId: "band-a" });
  const today = new ManagerTodayService(prisma, null, null, null, null, null, null);
  const viaToday = await today.whatsWorking("band-a", now);
  assert.deepEqual(viaToday, direct);
  const models = new Set(db.calls.map(([model]) => model));
  assert.deepEqual([...models].sort(), ["auditEvent", "bookingCampaignDelivery", "managerSettings"], "reads only these tables, all with findMany or findUnique");
});

test("the capped window reads the newest pitches, and each recipient keeps its first email in the window", async () => {
  let args;
  const rows = [];
  for (let i = 0; i < 10; i += 1) {
    const early = delivery("band-a", i, { replied: true });
    // A follow-up a week later; the reply came before it, so only the first email earned it.
    const later = { ...early, id: `band-a-d${i}b`, sentAt: new Date(+sentAt + 7 * 86_400_000) };
    rows.push(early, later);
  }
  const db = {
    bookingCampaignDelivery: {
      findMany: async (query) => {
        args = query;
        // Postgres honours orderBy desc: newest first.
        return [...rows].sort((a, b) => +b.sentAt - +a.sentAt).map(selectedDelivery);
      }
    },
    auditEvent: { findMany: async () => [] }
  };
  const snapshot = await loadWhatsWorking(db, "band-a", "UTC");
  // createdAt, not sentAt: a draft-only pitch a person sent by hand has no sentAt but still counts.
  assert.deepEqual(args.orderBy, [{ createdAt: "desc" }, { id: "desc" }], "the cap must drop the oldest pitches");
  assert.equal(args.take, 5000);
  assert.equal(snapshot.pitches, 10);
  assert.deepEqual([snapshot.overall.steps[0].tries, snapshot.overall.steps[0].reached], [10, 10], "each recipient's first email keeps its reply");
});

test("Home and venue learning exclude simulations, missing proof, mismatched messages and reserved addresses", async () => {
  const deliveries = Array.from({ length: 5 }, (_, i) => {
    const row = delivery("band-a", i);
    if (i === 0) row.approval.payload.executionResult.gmailMode = "mock";
    if (i === 3) row.approval.payload.drafts[0].message.to = "buyer@example.test";
    return row;
  });
  deliveries[1].approval.payload = {};
  deliveries[2].providerMessageId = "wrong";
  const db = fakeDb(deliveries, []);
  assert.equal((await loadWhatsWorking(db, "band-a", "UTC")).pitches, 1);
  assert.equal((await learningMod.loadOutcomeLearning(db, "band-a", "UTC")).pitches, 1);
});

test("learning keeps reported pitches separate from test drafts, sample addresses and misbound campaigns", async () => {
  const row = delivery("band-a", 1);
  row.status = "drafted";
  row.sentAt = null;
  row.attemptedAt = sentAt;
  row.providerMessageId = null;
  row.approval.actionType = "outbound_email_batch";
  const payload = row.approval.payload;
  payload.campaign.deliveryMode = "draft_only";
  payload.executionResult = { gmailMode: "mock", drafts: [{ draftId: "mock-draft-1", providerMode: "mock" }] };
  const db = fakeDb([row], []);
  const pitches = async () => (await loadWhatsWorking(db, "band-a", "UTC")).pitches;
  assert.equal(await pitches(), 0, "recipient status alone cannot validate a simulation");
  row.recipient.manualSendReportedAt = new Date(+sentAt + 86400000);
  assert.equal(await pitches(), 1, "a person may report an independent send to a real address");
  payload.drafts[0].message.to = "buyer@example.test";
  assert.equal(await pitches(), 0, "a report never promotes sample data");
  payload.drafts[0].message.to = "buyer@club.live";
  payload.campaign.recipients[0].recipientId = "a-sibling";
  assert.equal(await pitches(), 0, "never borrow another recipient's report");
  payload.campaign.recipients[0].recipientId = row.recipient.id;
  row.recipient.manualSendReportedAt = null;
  assert.equal(await pitches(), 0, "undo removes the only evidence");
  payload.executionResult = { gmailMode: "real", drafts: [{ draftId: "real", providerMode: "real" }] };
  assert.equal(await pitches(), 1, "preserve a real initial draft marked sent in the recipient history");
});
