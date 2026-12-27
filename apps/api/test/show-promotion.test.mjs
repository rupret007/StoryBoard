import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { SHOW_PROMOTION_APPROVAL, showPromotionPrepareSchema } from "@storyboard/shared";
import approvalsMod from "../dist/approvals/approval-lifecycle.js";
import serviceMod from "../dist/operations/show-promotion.service.js";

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

test("automatic promotion preserves a Prisma transaction abort while manual preparation reports a conflict", async () => {
  const failure = Object.assign(new Error("write conflict"), { code: "P2034" });
  let attempts = 0;
  const service = new serviceMod.ShowPromotionService({ client: {
    bandEvent: { findFirst: async () => ({
      id: "show", type: "gig", status: "confirmed", title: "Test show", locationName: "The Hall",
      startsAt: new Date("2040-06-10T18:00:00Z"), timezone: "America/Chicago",
      artist: { name: "Test Band", socialVoiceProfile: null }, approvals: [], tasks: []
    }) },
    approvalRequest: { findFirst: async () => null },
    $transaction: async () => { attempts++; throw failure; }
  } }, {}, {});
  const actor = { id: "op", email: "owner@example.com", name: null };
  const now = new Date("2040-05-01T00:00:00Z");
  await assert.rejects(service.prepareIfReady("band", "show", actor, now), (error) => error === failure);
  await assert.rejects(service.prepare("band", "show", { details: {} }, actor, now), { status: 409 });
  assert.equal(attempts, 2);
});
