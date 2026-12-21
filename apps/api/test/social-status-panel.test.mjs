import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { SocialStatusService } = require("../dist/manager/social-status.service.js");
const { SocialStatusController } = require("../dist/manager/social-status.controller.js");

const DAY_MS = 86_400_000;
const WRITES = /create|update|delete|upsert|executeRaw|queryRaw/;

test("the social status read stays in one band and does not write", async () => {
  const now = new Date("2026-06-16T03:30:00.000Z");
  const writes = [];
  const reads = [];
  const db = new Proxy({}, {
    get(_target, model) {
      return new Proxy({}, {
        get(_model, method) {
          return async (args) => {
            const name = `${String(model)}.${String(method)}`;
            if (WRITES.test(String(method))) {
              writes.push(name);
              throw new Error(`social status tried to ${name}`);
            }
            reads.push({ name, args });
            if (model === "socialPost") {
              assert.equal(args.where.artistId, "band-a");
              return [
                {
                  id: "post-other", artistId: "band-b", note: "Other band reel",
                  targets: [{ id: "target-other", platform: "instagram", status: "posted", externalPostId: "other", enabled: true }],
                  sendLogs: [{
                    id: "log-other", artistId: "band-b", targetId: "target-other", platform: "instagram", outcome: "sent",
                    adapterMode: "real", externalPostId: "other", attemptedAt: now.toISOString(), requestSummary: { deliveryState: "published" }
                  }]
                },
                {
                  id: "post-real", artistId: "band-a", note: "Manic",
                  targets: [
                    { id: "target-real", platform: "instagram", status: "posted", externalPostId: "ig-real", enabled: true },
                    { id: "target-sim", platform: "facebook", status: "posted", externalPostId: "fb-sim", enabled: true },
                    { id: "target-lost", platform: "facebook", status: "unknown", externalPostId: null, enabled: true }
                  ],
                  sendLogs: [
                    {
                      id: "log-real", artistId: "band-a", targetId: "target-real", platform: "instagram", outcome: "sent",
                      adapterMode: "real", externalPostId: "ig-real", attemptedAt: new Date(now.getTime() - 52 * DAY_MS).toISOString(),
                      requestSummary: { deliveryState: "published" }
                    },
                    {
                      id: "log-sim", artistId: "band-a", targetId: "target-sim", platform: "facebook", outcome: "simulated",
                      adapterMode: "mock", externalPostId: "fb-sim", attemptedAt: now.toISOString(), requestSummary: {}
                    },
                    {
                      id: "log-lost", artistId: "band-a", targetId: "target-lost", platform: "facebook", outcome: "unknown",
                      adapterMode: "real", externalPostId: null, attemptedAt: now.toISOString(), requestSummary: {}
                    }
                  ]
                }
              ];
            }
            if (model === "approvalRequest") {
              assert.equal(args.where.artistId, "band-a");
              assert.deepEqual(args.where.status.in, ["proposed", "pending"]);
              assert.deepEqual(args.where.actionType.in, ["social_post_batch", "show_promotion_review"]);
              return [
                { id: "approval-other", artistId: "band-b", title: "Other band approval", status: "pending", actionType: "social_post_batch", event: null },
                { id: "approval-mail", artistId: "band-a", title: "Send a pitch", status: "pending", actionType: "outbound_email_batch", event: null },
                { id: "approval-1", artistId: "band-a", title: "Review the Manic clip", status: "pending", actionType: "social_post_batch", event: { artistId: "band-a" } }
              ];
            }
            if (model === "task") {
              assert.equal(args.where.artistId, "band-a");
              assert.equal(args.where.sourceKey.startsWith, "show_promotion_v1:");
              return [{
                id: "kit-today", artistId: "band-a", title: "Share a day-of reminder", status: "todo",
                dueAt: new Date("2026-06-15T00:00:00.000Z"), sourceKey: "show_promotion_v1:show-1:day-of", eventId: "show-1",
                event: { artistId: "band-a", title: "Late show", timezone: "America/Chicago" }
              }];
            }
            if (model === "socialAnalyticsSnapshot") {
              assert.equal(args.where.artistId, "band-a");
              return [];
            }
            return [];
          };
        }
      });
    }
  });
  const panel = await new SocialStatusService({ client: db }).read("band-a", now);
  assert.deepEqual(writes, []);
  assert.equal(panel.artistId, "band-a");
  assert.equal(panel.externalWrites, false);
  assert.equal(panel.readOnly, true);
  assert.equal(panel.daysDark, 52);
  assert.equal(panel.lastConfirmedPost.label, "Manic");
  assert.equal(panel.lastConfirmedPost.platform, "Instagram");
  assert.equal(panel.pendingApprovals.count, 1);
  assert.equal(panel.pendingApprovals.items[0].href, "/approvals#approval-approval-1");
  assert.equal(panel.stuckReceipts.count, 1);
  assert.match(panel.stuckReceipts.items[0].summary, /Outcome unknown/);
  assert.doesNotMatch(panel.stuckReceipts.items[0].summary, /Simulated/);
  assert.equal(panel.promotionKit.items[0].dueOn, "2026-06-15");
  assert.equal(panel.promotionKit.items[0].timing, "today");
  assert.equal(panel.promotionKit.items[0].timeZone, "America/Chicago");
  assert.equal(panel.empty, false);
  assert.doesNotMatch(JSON.stringify(panel), /Other band|band-b|Send a pitch/);
  assert.equal(reads.some((row) => row.name === "socialPost.create"), false);
});

test("an empty band stays dark without inventing a public post", async () => {
  const db = new Proxy({}, {
    get() {
      return new Proxy({}, { get: () => async () => [] });
    }
  });
  const panel = await new SocialStatusService({ client: db }).read("band-empty", new Date("2026-06-16T03:30:00.000Z"));
  assert.equal(panel.empty, true);
  assert.equal(panel.daysDark, null);
  assert.equal(panel.lastConfirmedPost, null);
  assert.equal(panel.pendingApprovals.count, 0);
  assert.equal(panel.stuckReceipts.count, 0);
  assert.equal(panel.promotionKit.count, 0);
  assert.match(panel.emptyDetail, /No confirmed public post/);
  assert.match(panel.scheduleNote, /Metricool/);
  assert.equal(panel.externalWrites, false);
});

test("viewers can read social status and a non-member does not", async () => {
  const calls = [];
  const controller = new SocialStatusController(
    { resolveArtistId: async (operatorId, _session, header) => { calls.push(["resolve", operatorId, header]); return header; } },
    {
      assertCanRead: async (operatorId, artistId) => {
        calls.push(["read", operatorId, artistId]);
        if (operatorId === "outsider") {
          const error = new Error("Not a member of this artist");
          error.status = 403;
          throw error;
        }
      }
    },
    {
      read: async (artistId) => {
        calls.push(["service", artistId]);
        return { artistId, externalWrites: false, readOnly: true, daysDark: null, empty: true, pendingApprovals: { count: 0, href: "/approvals", items: [] }, stuckReceipts: { count: 0, href: "/social", items: [] }, promotionKit: { count: 0, items: [] }, lastConfirmedPost: null, emptyDetail: "empty", scheduleNote: "note", version: "social_status_panel_v1" };
      }
    }
  );
  const viewed = await controller.read({ id: "viewer" }, { storyboardSession: null }, "band-a");
  assert.equal(viewed.artistId, "band-a");
  assert.equal(viewed.readOnly, true);
  assert.equal(viewed.externalWrites, false);
  assert.deepEqual(calls, [["resolve", "viewer", "band-a"], ["read", "viewer", "band-a"], ["service", "band-a"]]);
  await assert.rejects(
    () => controller.read({ id: "outsider" }, { storyboardSession: null }, "band-b"),
    (error) => error.status === 403
  );
  assert.equal(calls.some((row) => row[0] === "service" && row[1] === "band-b"), false);
});

test("only an extra record signals a partial social read and never enters the answer", async () => {
  const empty = { findMany: async () => [] };
  for (const size of [100, 101]) {
    const client = { approvalRequest: empty, task: empty, socialAnalyticsSnapshot: empty, socialPost: {
      findMany: async ({ take, select }) => {
        assert.equal(take, 101);
        assert.equal(select.metricoolPostId, true);
        return Array.from({ length: size }, (_, i) => ({ artistId: "a", id: String(i), metricoolPostId: i === 100 ? "excluded" : null }));
      }
    } };
    const panel = await new SocialStatusService({ client }).read("a");
    assert.equal(panel.truncated, size > 100);
    assert.equal(panel.savedReferences.count, 0);
  }
});
