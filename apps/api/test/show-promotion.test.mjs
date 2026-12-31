import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { SHOW_PROMOTION_APPROVAL, showPromotionPrepareSchema } from "@storyboard/shared";
import approvalsMod from "../dist/approvals/approval-lifecycle.js";
import serviceMod from "../dist/operations/show-promotion.service.js";
import promotionMod from "../dist/operations/prepare-show-promotion.js";

test("promotion approvals support review only and cannot execute", () => {
  const { approvalActionIsExecutable, approvalLifecycleStage } = approvalsMod;
  assert.equal(approvalActionIsExecutable(SHOW_PROMOTION_APPROVAL), false);
  const approval = { actionType: SHOW_PROMOTION_APPROVAL, executionAttemptedAt: null };
  assert.equal(approvalLifecycleStage({ ...approval, status: "pending" }), "pending_decision");
  assert.equal(approvalLifecycleStage({ ...approval, status: "approved" }), "approved_not_executable");
});

test("prepare accepts public details only and rejects invalid URLs cleanly", () => {
  const expectedRevision = "a".repeat(64);
  assert.equal(showPromotionPrepareSchema.safeParse({ expectedRevision, details: {} }).success, true);
  for (const details of [
    { fromEmail: "operator@example.test" },
    { ticketUrl: "bad", ticketType: "Tickets" },
    { ticketUrl: "javascript:bad", ticketType: "Tickets" },
    { ticketUrl: "https://example.test/tickets" },
    { venueHandle: "https://example.test" },
    { send: true }
  ]) {
    assert.equal(showPromotionPrepareSchema.safeParse({ expectedRevision, details }).success, false);
  }
});

test("promotion reads only booked shows and only fields needed for the draft", async () => {
  const service = new serviceMod.ShowPromotionService({ client: {
    bandEvent: { findFirst: async ({ where, select }) => {
      assert.deepEqual(where, { id: "show-1", artistId: "band-1", type: "gig", status: { in: ["confirmed", "completed"] } });
      assert.deepEqual(select.venue.where, { artistId: "band-1" });
      assert.equal(select.tasks.where.artistId, "band-1");
      assert.equal(select.approvals.where.artistId, "band-1");
      for (const field of ["productionNotes", "guaranteeMinor", "contact", "settlement"]) assert.equal(select[field], undefined);
      return null;
    } }
  } }, {}, {});
  await assert.rejects(service.get("band-1", "show-1"), { status: 404 });
});

test("only callers with a retry loop receive the original promotion transaction abort", async () => {
  const failure = Object.assign(new Error("write conflict"), { code: "P2034" });
  let attempts = 0;
  const prisma = { client: {
    bandEvent: { findFirst: async () => ({
      id: "show", type: "gig", status: "confirmed", title: "Test show", locationName: "The Hall",
      startsAt: new Date(Date.now() + 30 * 86_400_000), timezone: "America/Chicago",
      artist: { name: "Test Band", socialVoiceProfile: null }, approvals: [], tasks: []
    }) },
    approvalRequest: { findFirst: async () => null },
    $transaction: async () => { attempts++; throw failure; }
  } };
  const actor = { id: "op", email: "owner@example.com", name: null };
  const auto = (options) => promotionMod.prepareShowPromotionIfReady(prisma, {}, {}, "band", "show", actor.id, actor.email, options);
  await assert.rejects(auto({ rethrowSerializationAbort: true }), (error) => error === failure);
  await assert.doesNotReject(auto());
  const service = new serviceMod.ShowPromotionService(prisma, {}, {});
  await assert.rejects(service.prepareIfReady("band", "show", actor), (error) => error === failure);
  await assert.rejects(service.prepare("band", "show", { details: {} }, actor), { status: 409 });
  assert.equal(attempts, 4);
});

for (const [hour, local] of [["00", "7:00 PM CDT"], ["12", "7:00 AM CDT"]]) {
  test(`a confirmed ${hour}:00 UTC start matching the opportunity survives without an end`, async () => {
    const startsAt = new Date(`2031-06-15T${hour}:00:00Z`);
    const service = new serviceMod.ShowPromotionService({ client: {
      bandEvent: { findFirst: async () => ({
        id: "gig", type: "gig", status: "confirmed", title: "Summer session", locationName: "Maple Hall",
        startsAt, endsAt: null, timezone: "America/Chicago", opportunity: { targetDate: startsAt },
        artist: { name: "Lantern Parade", socialVoiceProfile: null }, approvals: [], tasks: []
      }) }
    } }, {}, {});
    const { kit } = await service.get("band", "gig");
    assert.ok(kit.startLabel.includes(local), kit.startLabel);
    assert.ok(kit.startLabel.includes(hour === "00" ? "Jun 14" : "Jun 15"));
  });
}
