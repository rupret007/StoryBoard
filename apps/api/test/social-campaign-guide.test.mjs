import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { SocialWeeklyPlanService } = require("../dist/manager/social-weekly-plan.service.js");

function fixture() {
  const actor = { operatorId: "op", label: "Member" };
  const show = { id: "gig", artistId: "band", status: "confirmed", type: "gig", title: "Hall",
    startsAt: new Date("2099-05-10T20:00:00Z"), timezone: "America/Chicago" };
  const account = { id: "fb", artistId: "band", status: "active", platform: "facebook",
    accountLabel: "Hall Band", externalAccountId: "mock-fb", adapterMode: "mock", voiceKey: "unknown" };
  const db = {
    $transaction: fn => fn(db),
    artistMembership: { findUnique: async () => ({ role: "member" }) },
    artistPlan: { findUnique: async () => ({ plan: "pro" }) },
    bandEvent: {
      findFirst: async () => null,
      findMany: async ({ select } = {}) => {
        const venue = show.venue && (!select?.venue?.where?.artistId || show.venue.artistId === select.venue.where.artistId)
          ? { name: show.venue.name } : (select?.venue ? null : show.venue);
        return [{ ...show, venue }];
      }
    },
    artist: { findUnique: async () => ({ id: "band", socialMetadata: null }) },
    socialAccount: { findMany: async () => [account] },
    socialMediaAsset: { findMany: async () => [] },
    socialPost: { findMany: async () => [] },
    auditEvent: { count: async () => 0 }
  };
  const audit = [];
  const service = new SocialWeeklyPlanService({ client: db }, { log: async row => audit.push(row) });
  const call = body => service.campaign("band", body, actor);
  const preview = { action: "preview", eventId: "gig", goal: "attendance" };
  return { db, actor, show, account, call, preview, audit };
}

test("campaign generation requires paid planning and current membership and is throttled", async () => {
  for (const [model, method, result, status] of [
    ["artistPlan", "findUnique", { plan: "free" }, 402],
    ["artistMembership", "findUnique", { role: "viewer" }, 403],
    ["auditEvent", "count", 100, 429]
  ]) {
    const { db, call, preview } = fixture();
    db[model][method] = async () => result;
    await assert.rejects(call(preview), { status });
  }
});

test("campaign save binds actor, occurrence and current account before any write", async () => {
  const { call, preview, account, actor, show, audit } = fixture();
  const { previews: [item] } = await call(preview);
  const save = { ...preview, action: "save", accountId: "fb", binding: item.binding, caption: "Come along!" };
  await assert.rejects(call({ ...save, accountId: "sibling" }), { status: 409 });
  await assert.rejects(call({ ...save, caption: "Thanks for coming last night!" }), { status: 400 });
  actor.operatorId = "other";
  await assert.rejects(call(save), { status: 409 });
  actor.operatorId = "op";
  account.artistId = "sibling";
  await assert.rejects(call(save), { status: 409 });
  account.artistId = "band";
  show.startsAt = new Date("2099-05-11T20:00:00Z");
  await assert.rejects(call(save), { status: 409 });
  show.startsAt = new Date(0);
  await assert.rejects(call(preview), { status: 409 });
  assert.doesNotMatch(JSON.stringify(audit), /Come along/);
});

test("local revisions are disabled, auditable and cannot be replayed or linked to an unknown CTA", async () => {
  const { db, call, preview, audit } = fixture();
  const posts = [];
  db.socialPost.findMany = async () => posts;
  db.socialPost.create = async ({ data }) => {
    const target = { id: "target", status: "draft", ...data.targets.create };
    posts.push({ ...data, targets: [target], _count: { sendLogs: 0 } });
    return posts[0];
  };
  db.socialPost.update = async () => posts[0];
  db.socialPostTarget = { updateMany: async ({ data }) => {
    Object.assign(posts[0].targets[0], data);
    return { count: 1 };
  } };
  const { previews: [first] } = await call(preview);
  const save = { ...preview, action: "save", accountId: "fb", binding: first.binding, caption: "See you there!" };
  for (const caption of ["Come tomorrow", "Come tonight", "Tickets https://unknown.example", "x".repeat(first.limit + 1)]) {
    await assert.rejects(call({ ...save, caption }), { status: 400 });
  }
  const { preview: saved } = await call(save);
  assert.equal(posts[0].approvalRequestId, undefined);
  assert.equal(posts[0].targets[0].enabled, false);
  assert.equal(posts[0].targets[0].isDraftOnly, true);
  await assert.rejects(call(save), { status: 409 });
  await assert.rejects(call({ ...save, binding: saved.binding }), { status: 409 });
  const next = await call({ ...save, binding: saved.binding, caption: "Bring the crew!" });
  assert.deepEqual(next.preview.history, ["See you there!", "Bring the crew!"]);
  assert.equal(posts.length, 1);
  assert.doesNotMatch(JSON.stringify(audit), /See you there|Bring the crew/);
  const target = posts[0].targets[0];
  for (const change of [{ id: "replaced" }, { accountId: "foreign" }, { enabled: true },
    { updatedAt: new Date() }, { caption: "Edited elsewhere" }]) {
    posts[0].targets[0] = { ...target, ...change };
    await assert.rejects(call({ ...save, binding: next.preview.binding }), { status: 409 });
  }
  posts[0].targets[0] = target;
  posts[0].approvalRequestId = "already-submitted";
  await assert.rejects(call({ ...save, binding: next.preview.binding }), { status: 409 });
});

test("unverified assets and disabled platforms cannot become destinations", async () => {
  const { db, call, preview, account } = fixture();
  db.socialMediaAsset.findMany = async () => [{ id: "asset", artistId: "other", uploadStatus: "ready" }];
  await assert.rejects(call({ ...preview, assetId: "asset" }), { status: 409 });
  account.platform = "unknown";
  assert.equal((await call({ action: "options" })).accountCount, 0);
  await assert.rejects(call(preview), { status: 409 });
});

test("a ticket CTA needs an approved promotion for this occurrence and current facts", async () => {
  const { db, call, show, preview } = fixture();
  const details = { ticketType: "Tickets", ticketUrl: "https://tickets.example/show" };
  const approval = await preparePromotion(db, show, details);
  const request = { ...preview, goal: "tickets" };
  const { previews: [item] } = await call(request);
  assert.equal(item.ticketUrl, details.ticketUrl);
  assert.ok(item.caption.includes(details.ticketUrl));
  for (const change of [{ contentHash: "0".repeat(64) }, { approvedSnapshot: null }, { approvedSnapshot: {} },
    { approvedSnapshot: { ...approval.approvedSnapshot, payload: {} } }, { revision: 0 }]) {
    const original = { ...approval };
    Object.assign(approval, change);
    assert.equal((await call(request)).previews[0].ticketUrl, null);
    await assert.rejects(call({ ...request, action: "save", accountId: item.accountId,
      binding: item.binding, caption: item.caption }), { status: 409 });
    Object.assign(approval, original);
  }
  approval.revision++;
  await assert.rejects(call({ ...request, action: "save", accountId: item.accountId,
    binding: item.binding, caption: item.caption }), { status: 409 });
  approval.status = "pending";
  assert.equal((await call(request)).previews[0].ticketUrl, null);
  await assert.rejects(call({ ...request, action: "save", accountId: item.accountId,
    binding: item.binding, caption: item.caption }), { status: 409 });
  approval.status = "approved";
  show.locationName = "New venue";
  assert.equal((await call(request)).previews[0].ticketUrl, null);
});

test("a matching occurrence with a post on this platform blocks a second draft", async () => {
  const { db, call, preview } = fixture();
  db.socialPost.findMany = async () => [{ id: "existing", targets: [{ platform: "facebook" }] }];
  const { previews: [item] } = await call(preview);
  assert.equal(item.blocked, true);
  await assert.rejects(call({ ...preview, action: "save", accountId: item.accountId,
    binding: item.binding, caption: "See you there!" }), { status: 409 });
});

async function preparePromotion(db, show, details) {
  const { ShowPromotionService } = require("../dist/operations/show-promotion.service.js");
  const { approvalContentHash, freezeApproval } = require("../dist/approvals/approval-content-hash.js");
  show.locationName = "Example Club";
  const approvals = [];
  db.bandEvent.findFirst = async ({ select } = {}) => {
    const venue = show.venue && (!select?.venue?.where?.artistId || show.venue.artistId === select.venue.where.artistId)
      ? show.venue : (select?.venue ? null : show.venue);
    return { ...show, venue, artist: { name: "Example Band" }, approvals, tasks: [] };
  };
  db.approvalRequest = { updateManyAndReturn: async () => [] };
  db.task = { create: async () => {} };
  const promotions = new ShowPromotionService({ client: db }, {
    createMany: async (artistId, [input]) => {
      approvals.push({ ...JSON.parse(JSON.stringify(input)), artistId, id: "promo", revision: 1, status: "pending" });
      return approvals;
    },
    recordFirstDraft() {}
  }, { log: async () => {} });
  const { revision } = await promotions.get("band", show.id);
  await promotions.prepare("band", show.id, { expectedRevision: revision, details }, { id: "op" });
  const [row] = approvals;
  return Object.assign(row, { status: "approved", approvedAt: new Date(), approvedBy: "Member",
    contentHash: approvalContentHash(row), approvedSnapshot: freezeApproval(row) });
}

test("a generated caption uses a recorded place and does not treat the show title as the venue", async () => {
  const titled = fixture();
  titled.show.title = "Friday Night";
  const { previews: [plain] } = await titled.call(titled.preview);
  assert.doesNotMatch(plain.caption, /Friday Night/);
  const located = fixture();
  located.show.title = "Friday Night";
  located.show.locationName = "Example Hall";
  const { previews: [named] } = await located.call(located.preview);
  assert.match(named.caption, /Example Hall/);
  const venued = fixture();
  venued.show.title = "Friday Night";
  venued.show.venue = { artistId: "band", name: "Saved Hall" };
  const { previews: [venue] } = await venued.call(venued.preview);
  assert.match(venue.caption, /Saved Hall/);
  assert.doesNotMatch(venue.caption, /Friday Night/);
  const foreign = fixture();
  foreign.show.title = "Friday Night";
  foreign.show.venue = { artistId: "other", name: "Private Room" };
  const { previews: [borrowed] } = await foreign.call(foreign.preview);
  assert.doesNotMatch(borrowed.caption, /Private Room|Friday Night/);
});

test("a ticket preview keeps a foreign venue name out of the campaign", async () => {
  const { db, call, show, preview } = fixture();
  show.venue = { artistId: "other", name: "Private Room" };
  const details = { ticketType: "Tickets", ticketUrl: "https://tickets.example/show" };
  await preparePromotion(db, show, details);
  let ticketSelect;
  const findFirst = db.bandEvent.findFirst;
  db.bandEvent.findFirst = async (query) => {
    ticketSelect = query?.select;
    return findFirst(query);
  };
  const body = await call({ ...preview, goal: "tickets" });
  assert.deepEqual(ticketSelect?.venue?.where, { artistId: "band" });
  assert.equal(body.previews[0].ticketUrl, details.ticketUrl);
  assert.doesNotMatch(JSON.stringify(body), /Private Room/);
});

test("verified long links stay whole in evidence and each generated caption saves", async () => {
  for (const platform of ["instagram", "facebook"]) {
    const { db, show, account, call, preview } = fixture();
    account.platform = platform;
    const ticketUrl = "https://tickets.example/".padEnd(500, "x");
    await preparePromotion(db, show, { ticketType: "Tickets", ticketUrl });
    const request = { ...preview, goal: "tickets" };
    const { previews: [item] } = await call(request);
    assert.equal(item.ticketUrl, ticketUrl);
    assert.ok(item.caption.length <= item.limit);
    if (platform === "instagram") assert.doesNotMatch(item.caption, /https/);
    else assert.ok(item.caption.includes(ticketUrl));
    let written;
    db.socialPost.create = async ({ data }) => { written = data.targets.create; return { targets: [written] }; };
    await call({ ...request, action: "save", accountId: item.accountId, binding: item.binding, caption: item.caption });
    assert.equal(written.caption, item.caption);
  }
});

test("paid interval, membership and destination are checked again at save", async () => {
  const { db, call, preview, account } = fixture();
  const { previews: [item] } = await call(preview);
  const save = { ...preview, action: "save", accountId: item.accountId, binding: item.binding, caption: item.caption };
  account.accountLabel = "Changed";
  await assert.rejects(call(save), { status: 409 });
  account.accountLabel = item.account;
  for (const grant of [{ plan: "free" }, { plan: "pro", stripeSubscriptionId: "synthetic", currentPeriodEnd: new Date(0) }]) {
    db.artistPlan.findUnique = async () => grant;
    for (const request of [{ action: "options" }, preview, save]) await assert.rejects(call(request), { status: 402 });
  }
  db.artistPlan.findUnique = async () => ({ plan: "pro" });
  for (const seat of [null, { role: "viewer" }, { role: "member", id: "replacement" }]) {
    db.artistMembership.findUnique = async () => seat;
    await assert.rejects(call(save), { status: seat?.role === "member" ? 409 : 403 });
  }
});

test("only complete local media with valid limits remains eligible at save", async () => {
  const { db, call, preview } = fixture();
  const asset = { id: "poster", artistId: "band", uploadStatus: "ready", storageKey: "band/poster",
    byteSize: 12, receivedBytes: 12, filename: "poster.png", mimeType: "image/png", kind: "photo" };
  db.socialMediaAsset.findMany = async () => [asset];
  const request = { ...preview, assetId: asset.id };
  const { previews: [item] } = await call(request);
  assert.equal(item.mediaId, asset.id);
  for (const change of [{ receivedBytes: 11 }, { storageKey: null }, { storageKey: "other/poster" }, { byteSize: 0, receivedBytes: 0 }]) {
    db.socialMediaAsset.findMany = async () => [{ ...asset, ...change }];
    assert.deepEqual((await call({ action: "options" })).assets, []);
    await assert.rejects(call({ ...request, action: "save", accountId: item.accountId,
      binding: item.binding, caption: item.caption }), { status: 409 });
  }
});

test("same-time records need distinct venue evidence to allow another campaign", async () => {
  const { db, call, show, preview } = fixture();
  show.locationName = "Club One";
  show.venueId = "one";
  for (const [event, blocked] of [[{}, true], [{ locationName: "TBA" }, true], [{ locationName: " CLUB  ONE ", venueId: "copy" }, true],
    [{ venueId: "one", locationName: "Renamed" }, true], [{ venueId: "two", locationName: "Club Two" }, false]]) {
    db.socialPost.findMany = async () => [{ id: "post", eventId: "other", event, targets: [{ platform: "facebook" }] }];
    assert.equal((await call(preview)).previews[0].blocked, blocked);
  }
});

test("a show starting during the save transaction invalidates the preview", async () => {
  const { db, call, show, preview } = fixture();
  const { previews: [item] } = await call(preview);
  const original = Date.now;
  db.socialPost.findMany = async () => {
    Date.now = () => show.startsAt.getTime();
    return [];
  };
  try {
    await assert.rejects(call({ ...preview, action: "save", accountId: item.accountId,
      binding: item.binding, caption: item.caption }), { status: 409 });
  } finally {
    Date.now = original;
  }
});

test("a ticket approved before the evening caption change stays verifiable without approving new copy", async () => {
  const { createHash } = require("node:crypto");
  const { buildShowPromotion } = require("@storyboard/shared");
  const { ShowPromotionService } = require("../dist/operations/show-promotion.service.js");
  const { approvalContentHash, freezeApproval } = require("../dist/approvals/approval-content-hash.js");
  const { db, call, show, preview } = fixture();
  show.startsAt = new Date("2099-05-11T01:00:00Z");
  const details = { ticketType: "Tickets", ticketUrl: "https://tickets.example/show" };
  const row = await preparePromotion(db, show, details);
  const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  function previousKit(options) {
    const kit = buildShowPromotion({ ...show, bandName: "Example Band", voice: "unknown" }, options);
    const day = kit.steps.find(step => step.key === "day-of");
    for (const channel of ["instagram", "facebook"]) {
      day.drafts[channel] = day.drafts[channel].replace("The show is tonight.", "The show is today.");
    }
    day.drafts.x = kit.steps.find(step => step.key === "announce").drafts.x;
    return kit;
  }
  const kit = previousKit(details);
  row.payload = { ...row.payload, kit, factsRevision: digest(previousKit()), kitRevision: digest(kit) };
  row.contentHash = approvalContentHash(row);
  row.approvedSnapshot = freezeApproval(row);
  assert.equal((await call({ ...preview, goal: "tickets" })).previews[0].ticketUrl, details.ticketUrl);
  const workspace = await new ShowPromotionService({ client: db }, {}, {}).get("band", show.id);
  assert.equal(workspace.approval, null);
  assert.equal(workspace.needsRefresh, true);
});

test("an exact previous promotion can verify its ticket, never the new wording or a changed show", async () => {
  const { createHash } = require("node:crypto");
  const { buildShowPromotion } = require("@storyboard/shared");
  const { ShowPromotionService } = require("../dist/operations/show-promotion.service.js");
  const { approvalContentHash, freezeApproval } = require("../dist/approvals/approval-content-hash.js");
  const { db, call, show, preview } = fixture();
  const details = { ticketType: "Tickets", ticketUrl: "https://tickets.example/show" };
  const row = await preparePromotion(db, show, details);
  const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  function previousKit(options) {
    const kit = buildShowPromotion({ ...show, bandName: "Example Band", voice: "unknown" }, options);
    const day = kit.steps.find(step => step.key === "day-of");
    for (const channel of ["instagram", "facebook", "email"]) {
      day.drafts[channel] = day.drafts[channel].replace("The show is today.", "See you at the show today.");
    }
    const thank = kit.steps.find(step => step.key === "thank");
    const text = "Thanks to everyone who came out and to Example Club for having us.";
    thank.title = "Thank fans and the venue";
    thank.note = "Check that the show happened before using the thank-you draft.";
    thank.drafts = { instagram: text, facebook: text, x: text,
      email: `Subject: Thanks for coming out - Example Band\n\n${text}\n\nExample Band` };
    return kit;
  }
  const kit = previousKit(details);
  row.payload = { ...row.payload, kit, factsRevision: digest(previousKit()), kitRevision: digest(kit) };
  const freeze = () => Object.assign(row, { contentHash: approvalContentHash(row), approvedSnapshot: structuredClone(freezeApproval(row)) });
  freeze();
  const original = structuredClone(row);
  const ticket = async () => (await call({ ...preview, goal: "tickets" })).previews[0].ticketUrl;
  assert.equal(await ticket(), details.ticketUrl);
  const workspace = await new ShowPromotionService({ client: db }, {}, {}).get("band", show.id);
  assert.equal(workspace.approval, null);
  assert.equal(workspace.needsRefresh, true);
  assert.doesNotMatch(JSON.stringify(workspace.kit), /everyone who came out/);
  assert.deepEqual(row, original);
  show.locationName = "Moved show";
  assert.equal(await ticket(), null);
  show.locationName = "Example Club";
  row.approvedSnapshot = null;
  assert.equal(await ticket(), null);
  kit.steps[0].drafts.facebook = "Unrelated copy";
  row.payload.kitRevision = digest(kit);
  freeze();
  assert.equal(await ticket(), null);
});

test("campaign captions separate doors from music even without an explicit set time", async () => {
  const { call, preview, show } = fixture();
  show.doorsAt = new Date("2099-05-11T00:00:00Z");
  show.startsAt = new Date("2099-05-11T01:00:00Z");
  const { previews: [draft] } = await call(preview);
  assert.match(draft.caption, /Doors at 7:00 PM.*Music at 8:00 PM CDT/s);
});
