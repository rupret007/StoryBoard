import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { BookingCampaignsController } = require("../dist/booking/booking-campaigns.controller.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");

const actor = { id: "example-operator", email: "owner@example.com", name: null };
const req = { storyboardSession: { currentArtistId: "example-owner-band" } };

function fixture() {
  const stored = new Map();
  const audit = [];
  const prisma = {
    client: {
      artistMembership: {
        findUnique: async ({ where: { operatorId_artistId: key } }) => {
          assert.equal(key.operatorId, actor.id);
          return /^example-(owner|member|viewer)-band$/.test(key.artistId)
            ? { role: key.artistId.split("-")[1] }
            : null;
        }
      }
    }
  };
  const followUps = {
    cadence: async (artistId) => stored.get(artistId) ?? { firstDays: 7, secondDays: 14 },
    updateCadence: async (artistId, patch, actorInfo) => {
      const next = { firstDays: patch.firstDays, secondDays: patch.secondDays };
      stored.set(artistId, next);
      audit.push({ artistId, patch, actorOperatorId: actorInfo.actorOperatorId });
      return next;
    }
  };
  return {
    stored,
    audit,
    controller: new BookingCampaignsController(
      {},
      followUps,
      new MembershipService(prisma),
      new RolePolicyService(prisma)
    )
  };
}

test("follow-up cadence defaults to 7 and 14 days and any band member can read it", async () => {
  const { controller } = fixture();
  assert.deepEqual(await controller.followUpCadence(actor, req, "example-viewer-band"), {
    firstDays: 7, secondDays: 14
  });
  assert.deepEqual(await controller.followUpCadence(actor, req), { firstDays: 7, secondDays: 14 });
});

test("only an owner can change follow-up cadence, and invalid values are refused", async () => {
  const { controller, stored, audit } = fixture();
  await assert.rejects(controller.updateFollowUpCadence({ firstDays: 3, secondDays: 5 }, actor, req, "example-member-band"), { status: 403 });
  await assert.rejects(controller.updateFollowUpCadence({ firstDays: 3, secondDays: 5 }, actor, req, "example-viewer-band"), { status: 403 });
  await assert.rejects(controller.updateFollowUpCadence({ firstDays: 0, secondDays: 14 }, actor, req), { status: 400 });
  await assert.rejects(controller.updateFollowUpCadence({ firstDays: 7, secondDays: 91 }, actor, req), { status: 400 });
  await assert.rejects(controller.updateFollowUpCadence({ firstDays: 7, secondDays: 14, thirdDays: 21 }, actor, req), { status: 400 });
  assert.equal(stored.size, 0);
  assert.equal(audit.length, 0);

  const saved = await controller.updateFollowUpCadence({ firstDays: 3, secondDays: 5 }, actor, req);
  assert.deepEqual(saved, { firstDays: 3, secondDays: 5 });
  assert.deepEqual(await controller.followUpCadence(actor, req), { firstDays: 3, secondDays: 5 });
  assert.deepEqual(audit.map(({ artistId, patch }) => [artistId, patch]), [
    ["example-owner-band", { firstDays: 3, secondDays: 5 }]
  ]);
});
