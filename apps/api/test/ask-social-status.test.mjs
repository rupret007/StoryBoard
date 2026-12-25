import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import serviceModule from "../dist/manager/ask-storyboard.service.js";
import statusModule from "../dist/manager/ask-social-status.js";

const { AskStoryBoardService } = serviceModule;
const { presentSocialStatus } = statusModule;

const DAY_MS = 86_400_000;

test("an 11:30 p.m. Central kit task stays on the venue day and unconfirmed receipts are not posted", () => {
  const now = new Date("2026-06-16T03:30:00.000Z");
  const read = presentSocialStatus({
    artistId: "stalemate",
    now,
    posts: [
      {
        id: "post-other", artistId: "rad-dad", note: "Rad Dad only reel",
        targets: [{ id: "target-other", platform: "instagram", status: "posted", externalPostId: "rd" }],
        sendLogs: [{
          id: "log-other", artistId: "rad-dad", targetId: "target-other", platform: "instagram",
          outcome: "sent", adapterMode: "real", externalPostId: "rd", attemptedAt: now.toISOString(),
          requestSummary: { deliveryState: "published" }
        }]
      },
      {
        id: "post-real", artistId: "stalemate", note: "Manic",
        targets: [
          { id: "target-real", platform: "instagram", status: "posted", externalPostId: "ig-real" },
          { id: "target-sim", platform: "facebook", status: "posted", externalPostId: "fb-sim" },
          { id: "target-yt", platform: "youtube", status: "private_upload", externalPostId: "yt-1" },
          { id: "target-tt", platform: "tiktok", status: "processing", externalPostId: "tt-1" }
        ],
        sendLogs: [
          {
            id: "log-real", artistId: "stalemate", targetId: "target-real", platform: "instagram", outcome: "sent",
            adapterMode: "real", externalPostId: "ig-real", attemptedAt: new Date(now.getTime() - 52 * DAY_MS).toISOString(),
            requestSummary: { deliveryState: "published" }
          },
          {
            id: "log-sim", artistId: "stalemate", targetId: "target-sim", platform: "facebook", outcome: "simulated",
            adapterMode: "mock", externalPostId: "fb-sim", attemptedAt: now.toISOString(), requestSummary: {}
          },
          {
            id: "log-yt", artistId: "stalemate", targetId: "target-yt", platform: "youtube", outcome: "sent",
            adapterMode: "real", externalPostId: "yt-1", attemptedAt: now.toISOString(),
            requestSummary: { deliveryState: "published" }
          },
          {
            id: "log-tt", artistId: "stalemate", targetId: "target-tt", platform: "tiktok", outcome: "sent",
            adapterMode: "real", externalPostId: "tt-1", attemptedAt: now.toISOString(),
            requestSummary: { deliveryState: "published" }
          }
        ]
      }
    ],
    tasks: [
      {
        id: "kit-today", artistId: "stalemate", title: "Share a day-of reminder", status: "todo",
        dueAt: "2026-06-15T00:00:00.000Z", sourceKey: "show_promotion_v1:show-1:day-of",
        eventId: "show-1", eventArtistId: "stalemate", eventTitle: "Late show", eventTimeZone: "America/Chicago"
      },
      {
        id: "kit-late", artistId: "stalemate", title: "Too far out", status: "todo",
        dueAt: "2026-06-30T00:00:00.000Z", sourceKey: "show_promotion_v1:show-1:thank",
        eventId: "show-1", eventArtistId: "stalemate", eventTitle: "Late show", eventTimeZone: "America/Chicago"
      },
      {
        id: "kit-other", artistId: "rad-dad", title: "Rad Dad kit task", status: "todo",
        dueAt: "2026-06-15T00:00:00.000Z", sourceKey: "show_promotion_v1:show-2:day-of",
        eventId: "show-2", eventArtistId: "rad-dad", eventTitle: "Other show", eventTimeZone: "America/Chicago"
      }
    ],
    snapshots: [
      { id: "snap-other", artistId: "rad-dad", platform: "facebook", capturedAt: "2020-01-01T18:00:00.000Z" },
      { id: "snap", artistId: "stalemate", platform: "instagram", capturedAt: "2026-06-01T18:00:00.000Z" }
    ]
  });
  const confirmed = read.answer.split("\n").find((line) => line.startsWith("Last confirmed public post"));
  assert.match(confirmed ?? "", /Manic/);
  assert.match(confirmed ?? "", /52 days ago/);
  assert.doesNotMatch(confirmed ?? "", /YouTube|TikTok|Simulated|Rad Dad/);
  assert.match(read.answer, /Share a day-of reminder - .+Jun 15, 2026 \(today\)/);
  assert.doesNotMatch(read.answer, /Jun 14|Too far out|Rad Dad|2020/);
  assert.match(read.answer, /Not counted as posted/);
  assert.match(read.answer, /Simulated - nothing sent/);
  assert.match(read.answer, /Private upload - not public/);
  assert.match(read.answer, /Processing - publication unconfirmed/);
  assert.match(read.answer, /Last analytics import: Instagram · .+Jun 1, 2026/);
  assert.match(read.answer, /No Metricool blog is saved for this band/);
  assert.ok(read.evidence.some((row) => row.id === "post-real" && row.href === "/social" && row.facts.confirmed === true));
  assert.equal(read.evidence.some((row) => row.facts.countedAsPosted === true), false);
  assert.equal(read.panel.externalWrites, false);
  assert.equal(read.panel.readOnly, true);
  assert.equal(read.panel.artistId, "stalemate");
  assert.equal(read.panel.daysDark, 52);
  assert.equal(read.panel.lastConfirmedPost.postId, "post-real");
  assert.equal(read.panel.lastConfirmedPost.platform, "Instagram");
  assert.equal(read.panel.lastConfirmedPost.href, "/social");
  assert.equal(read.panel.stuckReceipts.count, 0);
  assert.equal(read.panel.promotionKit.count, 1);
  assert.equal(read.panel.promotionKit.items[0].dueOn, "2026-06-15");
  assert.equal(read.panel.promotionKit.items[0].timing, "today");
  assert.equal(read.panel.promotionKit.items[0].timeZone, "America/Chicago");
  assert.equal(read.panel.promotionKit.items.some((item) => item.id === "kit-other" || item.id === "kit-late"), false);
  assert.doesNotMatch(JSON.stringify(read.panel), /Rad Dad|YouTube|TikTok|Simulated/);

  const empty = presentSocialStatus({ artistId: "stalemate", now });
  assert.match(empty.answer, /No confirmed public post, pending social approval, stuck receipt, promotion-kit task, or saved reference is recorded/);
  assert.match(empty.answer, /No Metricool blog is saved for this band/);
  assert.equal(empty.evidence[0]?.href, "/social");
  assert.equal(empty.panel.empty, true);
  assert.equal(empty.panel.daysDark, null);
  assert.equal(empty.panel.lastConfirmedPost, null);
  assert.equal(empty.panel.pendingApprovals.count, 0);
  assert.equal(empty.panel.stuckReceipts.count, 0);
  assert.equal(empty.panel.promotionKit.count, 0);
  assert.equal(empty.panel.savedReferences.count, 0);
  assert.equal(empty.panel.truncated, false);
  assert.equal(empty.panel.externalWrites, false);

  const refused = presentSocialStatus({ artistId: "stalemate", now, publishRequest: true });
  assert.match(refused.answer, /^Nothing was posted\./);
});

test("Ask records social_status without calling ManagerService", async () => {
  const now = new Date("2026-12-17T18:00:00.000Z");
  const published = new Date(now.getTime() - 52 * DAY_MS);
  const audits = [];
  let modelCalls = 0;
  const writes = [];
  const deny = async (name) => {
    writes.push(name);
    throw new Error(`social status tried to ${name}`);
  };
  const client = {
    artist: { findUniqueOrThrow: async () => ({ name: "Stalemate" }) },
    socialPost: {
      findMany: async (query) => {
        assert.equal(query.where.artistId, "stalemate");
        return [{
          id: "post-1", artistId: "stalemate", note: "Manic",
          targets: [{ id: "target-1", platform: "instagram", status: "posted", externalPostId: "ig-1", enabled: true }],
          sendLogs: [{
            id: "log-1", artistId: "stalemate", targetId: "target-1", platform: "instagram", outcome: "sent",
            adapterMode: "real", externalPostId: "ig-1", attemptedAt: published, requestSummary: { deliveryState: "published" }
          }]
        }];
      },
      create: () => deny("create a post"),
      update: () => deny("update a post"),
      updateMany: () => deny("update posts")
    },
    approvalRequest: {
      findMany: async (query) => {
        assert.equal(query.where.artistId, "stalemate");
        // Ask also looks up any cited approval to decide whether an inline email card can
        // attach to the answer; a social-status citation is never an email approval.
        if (query.where.actionType.in.includes("outbound_email_batch")) return [];
        assert.deepEqual(query.where.actionType.in, ["social_post_batch", "show_promotion_review"]);
        return [{ id: "approval-1", artistId: "stalemate", title: "Review the Manic clip", status: "pending", actionType: "social_post_batch", event: null }];
      },
      create: () => deny("create an approval")
    },
    task: {
      findMany: async (query) => {
        assert.equal(query.where.artistId, "stalemate");
        assert.equal(query.where.sourceKey.startsWith, "show_promotion_v1:");
        return [];
      },
      create: () => deny("create a task")
    },
    socialAnalyticsSnapshot: {
      findMany: async (query) => {
        assert.equal(query.where.artistId, "stalemate");
        return [];
      },
      create: () => deny("create a snapshot")
    },
    socialSendLog: { create: () => deny("create a receipt") }
  };
  const service = new AskStoryBoardService(
    { client },
    { log: async (row) => audits.push(row) },
    { answerRecordedQuestion: async () => { modelCalls += 1; throw new Error("model"); } },
    {},
    {}
  );
  const operator = { id: "operator-1", email: "operator@example.test" };
  const read = await service.ask("stalemate", operator, "When did we last post?", now);
  assert.equal(modelCalls, 0);
  assert.equal(writes.length, 0);
  assert.equal(read.mode, "deterministic");
  assert.match(read.answer, /Last confirmed public post: Manic · Instagram · .* · 52 days ago/);
  assert.match(read.answer, /Review the Manic clip - pending · an Admin approves social posts/);
  assert.ok(read.citations.some((row) => row.href === "/social"));
  assert.equal(audits[0].action, "manager.question_answered");
  assert.equal(audits[0].metadata.intent, "social_status");
  assert.equal(audits[0].metadata.mode, "deterministic");

  const refused = await service.ask("stalemate", operator, "post the Manic clip", now);
  assert.equal(modelCalls, 0);
  assert.equal(writes.length, 0);
  assert.equal(refused.mode, "deterministic");
  assert.match(refused.answer, /Nothing was posted\./);
  assert.equal(audits[1].metadata.intent, "social_status");
  assert.equal(audits[1].metadata.mode, "deterministic");
  const greeted = await service.ask("stalemate", operator, "Hey Duder, post the Manic clip", now);
  assert.match(greeted.answer, /Nothing was posted\./);
  assert.equal(modelCalls, 0);
  assert.equal(writes.length, 0);
});

test("a saved calendar reference with pending targets needs verification without leaking owner notes", () => {
  const base = { artistId: "a", now: new Date(), metricool: { blogId: "99999881" } };
  const target = { id: "t", enabled: true, platform: "facebook", status: "pending" };
  const post = { id: "p", artistId: "a", metricoolPostId: "SECRET_REF", note: "PRIVATE_NOTE", targets: [target] };
  const read = (...posts) => presentSocialStatus({ ...base, posts });
  const legacy = read(post);
  assert.equal(legacy.panel.empty, false);
  assert.equal(legacy.panel.savedReferences.count, 1);
  assert.equal(legacy.panel.lastConfirmedPost, null);
  assert.match(legacy.panel.scheduleNote, /1 saved reference/);
  assert.match(legacy.answer, /date, platform and caption/);
  assert.doesNotMatch(JSON.stringify(legacy), /PRIVATE_NOTE|SECRET_REF|99999881/);
  assert.equal(read({ ...post, artistId: "b" }).panel.savedReferences.count, 0);
  assert.equal(read({ ...post, metricoolPostId: "   " }).panel.savedReferences.count, 0);
  assert.equal(read({ ...post, targets: [] }).panel.savedReferences.count, 1);
  const scheduled = { ...target, accountId: "account", status: "scheduled_in_metricool", externalPostId: post.metricoolPostId };
  const one = { ...post, targets: [scheduled] };
  const two = { ...post, id: "p2", targets: [{ ...scheduled, id: "t2" }] };
  const duplicate = read(one, two);
  assert.equal(duplicate.panel.savedReferences.count, 1);
  assert.doesNotMatch(JSON.stringify(duplicate), /PRIVATE_NOTE|SECRET_REF|99999881|recorded as scheduled/);
  const conflict = read(one, { ...two, targets: [{ ...scheduled, id: "t2", accountId: "other" }] });
  assert.equal(conflict.panel.savedReferences.items[0].reason, "ambiguous_ownership");
  assert.match(conflict.answer, /account/i);
  const incomplete = read(one, { ...two, targets: [{ ...scheduled, id: "t2", accountId: null }] });
  assert.match(incomplete.answer, /account ownership is unclear/i);
  assert.doesNotMatch(incomplete.answer, /conflicting account/i);
  const disabled = read({ ...one, targets: [{ ...scheduled, enabled: false }] });
  assert.equal(disabled.panel.savedReferences.count, 1);
  assert.match(disabled.answer, /no enabled targets/i);
  assert.doesNotMatch(disabled.answer, /Facebook listed|recorded as scheduled/);
  assert.equal(read({ ...one, metricoolPostId: null, targets: [{ ...scheduled, enabled: false }] }).panel.savedReferences.count, 0);
  const changed = read({ ...one, targets: [{ ...scheduled, externalPostId: "previous-id" }] });
  assert.equal(changed.panel.savedReferences.count, 1);
  assert.equal(changed.panel.savedReferences.items[0].reason, "mismatched_reference");
  assert.match(changed.answer, /references differ/i);
  assert.doesNotMatch(JSON.stringify(changed), /previous-id|SECRET_REF|Facebook listed/);
});

test("scheduling deduplication never discards distinct outcome records or disabled history", () => {
  const now = new Date();
  const t = { id: "a", enabled: true, platform: "instagram", status: "posted", externalPostId: "pub" };
  const log = { id: "log", artistId: "a", targetId: "b", platform: "instagram", outcome: "sent", adapterMode: "real",
    externalPostId: "pub", attemptedAt: now, requestSummary: { deliveryState: "published" } };
  const panel = targets => presentSocialStatus({ artistId: "a", now, posts: [{ artistId: "a", id: "p", targets, sendLogs: [log] }] }).panel;
  for (const enabled of [true, false]) assert.equal(panel([t, { ...t, id: "b", enabled }]).lastConfirmedPost?.postId, "p");
});
