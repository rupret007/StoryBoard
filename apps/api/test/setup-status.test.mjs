import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { MembershipService } = require("../dist/auth/membership.service.js");
const { SetupController } = require("../dist/setup/setup.controller.js");
const { SetupService } = require("../dist/setup/setup.service.js");

const operator = { id: "test-operator", email: "operator@example.com" };
const emptyArtist = "empty-test-band";
const readyArtist = "ready-test-band";

function fixture(artistId, { membershipCount = 1, pendingInvite = false } = {}) {
  const reads = [];
  const hasRecords = artistId === readyArtist;
  function read(model, expectedWhere, value, limit) {
    return async ({ where, take, select }) => {
      assert.deepEqual(where, { artistId, ...expectedWhere }, model);
      assert.equal(take, limit, model);
      if (limit === undefined) assert.ok(select, model);
      reads.push(model);
      return value;
    };
  }
  const prisma = {
    client: {
      artistBookingProfile: {
        findUnique: read("artistBookingProfile", {}, hasRecords ? {
          homeCity: "Example Market",
          genres: ["rock"],
          targetCapacityMin: 50,
          targetCapacityMax: 150,
          bookingPitch: "Test Band plays original music.",
          pressKitUrl: null,
          liveVideoUrl: "https://example.com/live"
        } : null)
      },
      bandMember: {
        findFirst: read("bandMember", { active: true }, hasRecords ? { id: "test-member" } : null)
      },
      venue: { count: read("venue", {}, hasRecords ? 3 : 0, 3) },
      documentTemplate: {
        findFirst: read("documentTemplate", { kind: "pitch_first" }, hasRecords ? { id: "test-template" } : null)
      },
      bookingCampaign: {
        findFirst: read("bookingCampaign", {}, hasRecords ? { id: "test-draft" } : null)
      },
      artistMembership: {
        findUnique: async ({ where: { operatorId_artistId: scope } }) => {
          assert.equal(scope.operatorId, operator.id);
          if (scope.artistId === emptyArtist) return { role: "owner" };
          if (scope.artistId === readyArtist) return { role: "viewer" };
          return null;
        },
        count: read("artistMembership", {}, membershipCount, 2)
      },
      artistMembershipInvite: {
        findFirst: read("artistMembershipInvite", { status: "pending" }, pendingInvite ? { id: "test-invite" } : null)
      }
    }
  };
  const controller = new SetupController(new SetupService(prisma), new MembershipService(prisma));
  const request = { storyboardSession: { currentArtistId: emptyArtist } };
  return { get: (header) => controller.get(operator, request, header), reads };
}

test("a new workspace starts with the booking profile and no completed steps", async () => {
  const { get, reads } = fixture(emptyArtist);
  const status = await get();
  assert.equal(status.artistId, emptyArtist);
  assert.equal(status.completed, 0);
  assert.equal(status.total, 6);
  assert.equal(status.nextStepId, "profile");
  assert.deepEqual(status.steps.map((step) => step.id), [
    "profile", "members", "press_kit", "venues", "templates", "first_campaign", "team"
  ]);
  assert.match(status.steps[0].detail, /home market, at least one genre, target capacity range, booking pitch/);
  assert.equal(status.steps.find((step) => step.id === "members").href, "/band");
  assert.equal(status.steps.find((step) => step.id === "press_kit").href, "/band");
  const templateStep = status.steps.find((step) => step.id === "templates");
  assert.match(templateStep.detail, /Add starter templates/);
  assert.equal(templateStep.href, "/booking-campaigns#first-pitch-template");
  assert.equal(reads.length, 7);
});

test("a viewer can read the explicitly selected band, and the optional step never blocks readiness", async () => {
  const { get, reads } = fixture(readyArtist);
  const status = await get(readyArtist);
  assert.equal(status.artistId, readyArtist);
  assert.equal(status.completed, 6);
  assert.equal(status.total, 6);
  assert.equal(status.nextStepId, null);
  assert.ok(status.steps.filter((step) => step.id !== "team").every((step) => step.done));
  assert.equal(status.steps.find((step) => step.id === "press_kit").href, "/band/epk");
  assert.equal(status.steps.find((step) => step.id === "team").done, false);
  assert.equal(reads.length, 7);
});

test("a second membership or pending invite completes the optional team step", async () => {
  for (const options of [{ membershipCount: 2 }, { pendingInvite: true }]) {
    const status = await fixture(emptyArtist, options).get();
    assert.equal(status.completed, 0);
    assert.equal(status.total, 6);
    assert.equal(status.nextStepId, "profile");
    assert.equal(status.steps.find((step) => step.id === "team").done, true);
  }
});

test("an inaccessible artist header is denied before the checklist reads", async () => {
  const { get, reads } = fixture(emptyArtist);
  await assert.rejects(() => get("unrelated-test-band"), { status: 403 });
  assert.deepEqual(reads, []);
});
