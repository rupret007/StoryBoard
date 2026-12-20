import test from "node:test";
import assert from "node:assert/strict";
import processorMod from "../dist/workflow-automation/workflow-job-processor.service.js";
import tokens from "../dist/booking/booking-replies.tokens.js";

test("campaign reply worker prepares drafts only for pitches checked successfully by that band's sync", async () => {
  const calls = [];
  const sync = {
    async sync(artistId, _actorLabel, _actorOperatorId, checked) {
      assert.equal(artistId, "example-artist-a");
      calls.push("sync");
      checked?.({ deliveryId: "example-pitch-a", subject: "Booking inquiry", inReplyTo: "<pitch@example.test>" });
      return { created: 1, failed: 0 };
    }
  };
  const followUps = {
    async prepareScheduled(artistId, pitches) {
      assert.equal(artistId, "example-artist-a");
      assert.deepEqual(pitches, [{ deliveryId: "example-pitch-a", subject: "Booking inquiry", inReplyTo: "<pitch@example.test>" }]);
      calls.push("prepare");
      return { prepared: 1 };
    }
  };
  const processor = new processorMod.WorkflowJobProcessorService({
    client: { artistBookingReplySettings: { findFirst: async ({ where }) => where.syncEnabled && where.artistId === "example-artist-a" ? where : null } }
  }, null, { get: () => true }, null, null, null, null, null, null, null, null, {
    get: (token) => token === tokens.BOOKING_REPLIES_SYNC ? sync : followUps
  });

  const result = await processor.process({ name: "booking-replies.sync", data: { artistId: "example-artist-a" } });
  assert.deepEqual(calls, ["sync", "prepare"]);
  assert.equal(result.created, 1);
  assert.equal(result.prepared, 1);
});
