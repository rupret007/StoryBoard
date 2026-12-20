import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const { socialComposerSeeds, socialPublishingStatus, socialConnectionLine } = shared;

const item = (over) => ({
  id: "i1", kind: "promo_arc", step: null, title: "Announce Friday", detail: "", idea: "Tease the Friday room", eventId: "ev-1",
  assetId: null, dueOn: "2026-12-15", href: "/social", publishes: false, ...over
});
const plan = (over) => ({
  id: "p1", artistId: "band-a", weekStart: "2026-12-14", weekEnd: "2026-12-20", status: "approved", statusLabel: "Approved",
  voiceKey: "unknown", voiceLabel: "", voiceNote: "", timeZone: "America/Chicago", items: [item()], undatedConfirmedShows: 0,
  unreadable: false, publishes: false, externalWrites: false, ...over
});

test("only this week's plan for the open band feeds the composer", () => {
  const list = { artistId: "band-a", currentWeekStart: "2026-12-14", plans: [
    plan({ id: "old", weekStart: "2026-12-07", items: [item({ id: "old-item" })] }),
    plan({ id: "other-band", artistId: "band-b", items: [item({ id: "b-item", title: "Other band" })] }),
    plan({ items: [item(), item({ id: "i2", idea: "", title: "Filler post", eventId: "ev-unknown" })] })
  ] };
  assert.deepEqual(socialComposerSeeds(list, ["ev-1"]), [
    { itemId: "i1", title: "Announce Friday", note: "Tease the Friday room", eventId: "ev-1", dueOn: "2026-12-15", planStatus: "approved" },
    { itemId: "i2", title: "Filler post", note: "Filler post", eventId: null, dueOn: "2026-12-15", planStatus: "approved" }
  ]);
  assert.deepEqual(socialComposerSeeds({ ...list, plans: [plan({ artistId: "band-b" })] }), []);
  assert.deepEqual(socialComposerSeeds({ ...list, plans: [plan({ unreadable: true })] }), []);
  assert.deepEqual(socialComposerSeeds(null), []);
});

test("publishing status is plain words and connection health names no token", () => {
  assert.equal(socialPublishingStatus("mock").label, "Simulated posting");
  assert.match(socialPublishingStatus("mock").detail, /Nothing is published/);
  assert.equal(socialPublishingStatus("real").label, "Live posting");
  assert.match(socialPublishingStatus("real").detail, /owner approval/);
  for (const value of Object.values(socialPublishingStatus("mock")).concat(Object.values(socialPublishingStatus("real")))) {
    assert.doesNotMatch(value, /adapter|mock/i);
  }
  assert.deepEqual(socialConnectionLine({ provider: "meta", status: "active", accountLabel: "Page A", healthStatus: "healthy" }), {
    title: "Facebook and Instagram · Page A", health: "Connected. The last check passed."
  });
  assert.match(socialConnectionLine({ provider: "youtube_publish", status: "active", accountLabel: null, healthStatus: "needs_reconnect" }).health, /Reconnect/);
  assert.match(socialConnectionLine({ provider: "tiktok", status: "reconnect_required", accountLabel: null }).health, /Needs reconnecting/);
  assert.match(socialConnectionLine({ provider: "meta", status: "active", accountLabel: null }).health, /Not checked yet/);
});
