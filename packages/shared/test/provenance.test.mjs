import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const { isSampleRecord, resolveRecordProvenance, safeExternalUrl, safeInternalHref, gmailThreadUrl, sampleRecordReason } = shared;

const HANGAR_NOTES = "Fictional demo venue. Booking email: booking@hangar-nine.example.test";

test("Hangar 9's seeded markers inside a real band read as sample data", () => {
  assert.equal(isSampleRecord({ artistSlug: "stalemate", notes: HANGAR_NOTES }), true);
  assert.equal(sampleRecordReason({ notes: HANGAR_NOTES }), "Fictional demo venue (not a real offer)");
  assert.equal(isSampleRecord({ artistSlug: "stalemate", recipientId: "demo-rcpt-hangar-nine" }), true);
  assert.equal(isSampleRecord({ email: "booking@hangar-nine.example.test" }), true);
  assert.equal(isSampleRecord({ text: "Write to booker@example.com" }), true);
  assert.equal(isSampleRecord({ notes: "This row is SAMPLE DATA for the walkthrough" }), true);
});

test("the Demo Band workspace and explicit flags read as sample data", () => {
  assert.equal(isSampleRecord({ artistSlug: "demo-band" }), true);
  assert.equal(isSampleRecord({ artistId: "demo-band-artist" }), true);
  assert.equal(sampleRecordReason({ artistSlug: "demo-band" }), "Demo workspace example");
  assert.equal(isSampleRecord({ isDemo: true }), true);
  assert.equal(isSampleRecord({ isSample: true }), true);
});

test("a real band's real record is not sample data", () => {
  assert.equal(isSampleRecord({}), false);
  assert.equal(isSampleRecord({ artistSlug: "stalemate", recipientId: "cm9realrecipient", notes: "Great room, ask for Dana.", email: "dana@realvenue.com" }), false);
  assert.equal(isSampleRecord({ isDemo: false, isSample: false, artistId: "cmxyz" }), false);
});

test("the Hangar 9 Instagram reply says plainly there is nothing real to open", () => {
  const result = resolveRecordProvenance({
    channel: "instagram", recipientId: "demo-rcpt-hangar-nine", notes: HANGAR_NOTES, artistSlug: "stalemate", noun: "reply"
  });
  assert.equal(result.isSample, true);
  assert.equal(result.sampleBadgeLabel, "Sample data");
  assert.equal(result.sampleReason, "Fictional demo venue (not a real offer)");
  assert.equal(result.sourceLabel, "Instagram DM");
  assert.equal(result.actionHref, null);
  assert.equal(result.actionLabel, null);
  assert.equal(result.isExternal, false);
  assert.equal(result.noLinkExplanation, "Sample demo reply: no real Instagram message exists");
});

test("external https links open with a channel-specific label", () => {
  const ig = resolveRecordProvenance({ channel: "instagram", permalink: "https://www.instagram.com/p/abc123/" });
  assert.equal(ig.actionHref, "https://www.instagram.com/p/abc123/");
  assert.equal(ig.actionLabel, "Open on Instagram");
  assert.equal(ig.isExternal, true);
  assert.equal(ig.noLinkExplanation, null);
  const site = resolveRecordProvenance({ website: "https://realvenue.com" });
  assert.equal(site.sourceLabel, "Venue website");
  assert.equal(site.actionLabel, "Open venue site");
  assert.equal(site.actionHref, "https://realvenue.com/");
  const mail = resolveRecordProvenance({ channel: "email", externalUrl: gmailThreadUrl("18c2f0a9b1d2e3f4") });
  assert.equal(mail.sourceLabel, "Email thread");
  assert.equal(mail.actionLabel, "Open email thread");
  assert.equal(mail.actionHref, "https://mail.google.com/mail/u/0/#all/18c2f0a9b1d2e3f4");
  const post = resolveRecordProvenance({ channel: "metricool", sourceUrl: "http://example.org.real-host.com/post/1" });
  assert.equal(post.sourceLabel, "Metricool post");
  assert.equal(post.actionLabel, "Open post");
});

test("internal thread links stay in the app", () => {
  const result = resolveRecordProvenance({ channel: "email", internalHref: "/booking?tab=replies#reply-abc", internalLabel: "Open in Inbox" });
  assert.equal(result.actionHref, "/booking?tab=replies#reply-abc");
  assert.equal(result.actionLabel, "Open in Inbox");
  assert.equal(result.isExternal, false);
  assert.equal(result.noLinkExplanation, null);
  assert.equal(resolveRecordProvenance({ internalHref: "/venues" }).actionLabel, "Open source");
});

test("missing links get an honest explanation", () => {
  assert.equal(resolveRecordProvenance({ channel: "instagram" }).noLinkExplanation, "Logged from Instagram: no direct link saved yet");
  assert.equal(resolveRecordProvenance({}).noLinkExplanation, "Manual entry: no external link");
  assert.equal(resolveRecordProvenance({}).sourceLabel, "Manual entry");
  assert.match(resolveRecordProvenance({ channel: "phone" }).noLinkExplanation, /no link to open/);
  assert.equal(resolveRecordProvenance({ channel: "website" }).noLinkExplanation, "No venue website saved yet");
  assert.equal(resolveRecordProvenance({ artistSlug: "demo-band", channel: "email", noun: "reply" }).noLinkExplanation,
    "Sample demo reply: no real email thread exists");
});

test("unsafe and placeholder URLs are never offered as links", () => {
  for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,hi", "vbscript:x", "//evil.com", "ftp://files.real.com",
    "https://booking.hangar-nine.example.test", "https://example.com/x", "https://localhost/x", "https://user:pw@real.com", "not a url", "/relative"]) {
    assert.equal(safeExternalUrl(bad), null, bad);
  }
  const result = resolveRecordProvenance({ channel: "instagram", sourceUrl: "javascript:alert(1)", internalHref: "javascript:alert(1)" });
  assert.equal(result.actionHref, null);
  assert.equal(result.isExternal, false);
  assert.ok(result.noLinkExplanation);
  for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "/javascript:alert(1)", "booking"]) {
    assert.equal(safeInternalHref(bad), null, bad);
  }
  assert.equal(gmailThreadUrl("logged:rcpt-1"), null);
  assert.equal(gmailThreadUrl("../../x"), null);
  assert.equal(gmailThreadUrl("demo-thread-hangar"), null);
});

test("provenance copy avoids long dashes", () => {
  const inputs = [{}, { channel: "instagram" }, { channel: "phone" }, { artistSlug: "demo-band" }, { notes: HANGAR_NOTES, channel: "facebook" }];
  for (const input of inputs) {
    const result = resolveRecordProvenance(input);
    for (const value of [result.sourceLabel, result.sampleReason, result.noLinkExplanation, result.actionLabel]) {
      if (value) assert.doesNotMatch(value, /[–—]/);
    }
  }
});
