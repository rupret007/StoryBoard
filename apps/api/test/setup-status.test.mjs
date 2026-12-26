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

function fixture() {
  const reads = [];
  const prisma = {
    client: {
      artist: {
        findUniqueOrThrow: async ({ where: { id }, select }) => {
          reads.push(id);
          assert.deepEqual(select.documentTemplates.where, { kind: "pitch_first" });
          assert.deepEqual(select.bookingCampaigns.where, { deliveryMode: "draft_only" });
          assert.deepEqual(select._count, { select: { events: { where: { type: "gig" } } } });
          const { OR: when, ...show } = select.events.where;
          assert.deepEqual(show, { type: "gig", status: { in: ["draft", "hold", "confirmed"] } });
          // Undated and coming shows count. One from last month does not, so Promote a show opens the add form.
          assert.deepEqual(when[0], { startsAt: null });
          const age = Date.now() - when[1].startsAt.gte.getTime();
          assert.ok(age >= 24 * 60 * 60 * 1000 && age < 25 * 60 * 60 * 1000);
          const ready = id === readyArtist;
          return {
            name: "Test Band",
            bookingProfile: ready ? {
              homeCity: "Example City", homeRegion: "Example Region", genres: ["Rock"],
              targetCapacityMin: 50, targetCapacityMax: 150, bookingPitch: "Test Band plays original music."
            } : null,
            bookingAgentSettings: ready ? { minFeeMinor: 0, blackoutDates: [] } : null,
            venues: [], bookingProspects: ready ? [{ id: "example-lead" }] : [],
            documentTemplates: ready ? [{ id: "example-template" }] : [],
            bookingCampaigns: ready ? [{ id: "example-draft" }] : [],
            // The ready band played a show that is over. It has started, and has none to promote.
            _count: { events: ready ? 1 : 0 },
            events: [],
            socialPosts: ready ? [{ id: "example-post" }] : []
          };
        }
      },
      artistMembership: {
        findUnique: async ({ where: { operatorId_artistId: scope } }) => {
          assert.equal(scope.operatorId, operator.id);
          if (scope.artistId === emptyArtist) return { role: "owner" };
          if (scope.artistId === readyArtist) return { role: "viewer" };
          return null;
        }
      }
    }
  };
  const controller = new SetupController(new SetupService(prisma), new MembershipService(prisma));
  const request = { storyboardSession: { currentArtistId: emptyArtist } };
  return { get: (header) => controller.get(operator, request, header), reads };
}

test("a new workspace starts with its band basics and no completed steps", async () => {
  const { get, reads } = fixture();
  const status = await get();
  assert.equal(status.artistId, emptyArtist);
  assert.equal(status.completed, 0);
  assert.equal(status.total, 6);
  assert.equal(status.nextStepId, "profile");
  assert.deepEqual([status.hasShow, status.hasShowAhead, status.hasPost], [false, false, false]);
  assert.deepEqual(reads, [emptyArtist]);
});

test("the explicitly selected band supplies the booking preferences, lead, template, and draft", async () => {
  const { get, reads } = fixture();
  const status = await get(readyArtist);
  assert.equal(status.artistId, readyArtist);
  assert.equal(status.completed, 5);
  assert.equal(status.nextStepId, "press_kit");
  assert.deepEqual([status.hasShow, status.hasShowAhead, status.hasPost], [true, false, true]);
  assert.deepEqual(reads, [readyArtist]);
});

test("an inaccessible artist header is denied before the checklist read", async () => {
  const { get, reads } = fixture();
  await assert.rejects(() => get("unrelated-test-band"), { status: 403 });
  assert.deepEqual(reads, []);
});
