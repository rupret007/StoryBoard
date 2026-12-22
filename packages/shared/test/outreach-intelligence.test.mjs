import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const {
  scoreOutreachTarget,
  planOutreachWaves,
  normalizeOutreachPipelineStage,
  enforceOutreachWritingRules,
  generateTailoredPitch,
  artistBookingProfileSchema
} = createRequire(import.meta.url)("../dist/index.js");

const profile = {
  bandName: "Paper Lights",
  genres: ["Folk"],
  targetCapacityMin: 50,
  targetCapacityMax: 200,
  showSwapMarket: "Lake City",
  setLengthMinutes: 35,
  changeoverMinutes: 8,
  activePromoTitle: "New single",
  activePromoUrl: "https://example.org/listen"
};
const target = {
  id: "a",
  kind: "venue",
  name: "River Room",
  city: "Bay City",
  genres: ["folk"],
  capacity: 100,
  hasEmail: true
};

test("legacy profile patches omit new fields and partial voice settings get defaults", () => {
  assert.deepEqual(artistBookingProfileSchema.parse({ genres: [] }), { genres: [] });
  assert.deepEqual(artistBookingProfileSchema.parse({ outreachWritingRules: {} }).outreachWritingRules, {
    concise: true,
    plainEnglish: true,
    noEmDashes: true
  });
  for (const patch of [
    { setLengthMinutes: 0 },
    { changeoverMinutes: -1 },
    { activePromoUrl: "javascript:alert(1)" }
  ]) {
    assert.equal(artistBookingProfileSchema.safeParse(patch).success, false);
  }
});

test("fit scores explain each component and respect the hard room boundary", () => {
  const best = scoreOutreachTarget({ ...target, showSwap: true }, profile);
  assert.equal(best.score, 100);
  assert.deepEqual(best.breakdown, { genreFit: 30, roomFit: 30, contactQuality: 20, swapPotential: 20 });
  assert.equal(scoreOutreachTarget({ ...target, capacity: 500 }, profile).excluded, false);
  for (const patch of [
    { capacity: 501 },
    { notes: "Oversized headliner room" },
    { oversizedHeadlinerRoom: true }
  ]) {
    const scored = scoreOutreachTarget({ ...target, ...patch }, profile);
    assert.ok(scored.excluded && scored.reason);
    assert.doesNotMatch(scored.reason, /[\u2013\u2014]/);
  }
  assert.equal(scoreOutreachTarget({ ...target, kind: "band" }, profile).breakdown.swapPotential, 20);
  assert.equal(
    scoreOutreachTarget({ ...target, kind: "promoter", genres: ["jazz"], hasEmail: false }, profile).score,
    30
  );
});

test("waves rank stably, respect limits and skip the entire winter blackout in band time", () => {
  const targets = [{ ...target, id: "b" }, target, { ...target, id: "c", capacity: 600 }];
  for (const now of ["2026-12-19", "2026-12-25", "2027-01-04"]) {
    const plan = planOutreachWaves(targets, profile, {
      now: new Date(now),
      wave1Limit: 1,
      timeZone: "America/New_York"
    });
    assert.equal(plan.wave2At, "2027-01-05T14:30:00.000Z");
    assert.deepEqual(
      [plan.wave1, plan.wave2, plan.excluded].map((rows) => rows.map((row) => row.id)),
      [["a"], ["b"], ["c"]]
    );
  }
  assert.equal(
    planOutreachWaves([], profile, { now: new Date("2026-07-06T15:00Z"), timeZone: "America/New_York" })
      .wave2At,
    "2026-07-07T13:30:00.000Z"
  );
});

test("pipeline stages distinguish drafts, recorded sends, replies and terminal outcomes", () => {
  const due = { now: new Date("2026-01-02"), followUpDueAt: "2026-01-01" };
  for (const [input, stage] of [
    ["starter_drafted", "queued"],
    ["sent", "sent"],
    ["reply_logged", "replied_warm"],
    [{ replyIntent: "offer" }, "replied_warm"],
    [{ ...due, status: "sent" }, "follow_up_due"],
    [{ ...due, status: "booked" }, "booked"],
    [{ ...due, replyIntent: "decline" }, "passed"],
    [{ ...due, excluded: true }, "excluded"]
  ])
    assert.equal(normalizeOutreachPipelineStage(input), stage);
});

test("drafts clean punctuation even with the general sanitizer disabled in preferences", () => {
  assert.equal(enforceOutreachWritingRules(" a  \u2014 b\u2013c -- d "), "a, b, c, d");
  assert.equal(enforceOutreachWritingRules("a--b", { noEmDashes: false }), "a--b");
  for (const kind of ["venue", "band", "promoter"]) {
    const draft = generateTailoredPitch(
      { ...target, kind, name: "River\u2014Room" },
      { ...profile, activePromoTitle: "New--single", outreachWritingRules: { noEmDashes: false } },
      { window: "May\u2013June" }
    );
    assert.doesNotMatch(draft.subject + draft.body, /[\u2013\u2014]|--/);
    assert.ok(draft.body.includes(profile.activePromoUrl));
    if (kind === "promoter") assert.equal(draft.subject, "Bay City | May, June | Paper Lights | Folk");
    if (kind === "venue") assert.match(draft.body, /open.*change over in 8 minutes/);
    if (kind === "band") assert.match(draft.body, /We play Folk\.[\s\S]*show swap in Lake City/);
    else assert.match(draft.body, /35 minute set/);
  }
});

test("outreach profiles omit private, credentialed and unsupported links", () => {
  const { outreachProfileLink } = createRequire(import.meta.url)("../dist/index.js");
  assert.equal(outreachProfileLink("https://musicbrainz.org/artist"), "https://musicbrainz.org/artist");
  for (const url of [null, "", "https://127.0.0.1/", "https://[::1]", "https://192.168.1.1",
    "https://localhost", "javascript:alert(1)", "http://musicbrainz.org", "https://name:secret@musicbrainz.org",
    "https://musicbrainz.org/?token=private", "https://musicbrainz.org/#secret", "https://a.local", "https://a.localhost", "https://a.test"]) {
    assert.equal(outreachProfileLink(url), null, String(url));
  }
});

test("the same rank can contain unknowns and preferences, never a confidence estimate", () => {
  const row = { kind: "band", genres: ["rock"], hasEmail: true };
  const scored = scoreOutreachTarget(row, { genres: ["rock"], showSwapMarket: "Lake City" });
  assert.equal(scored.score, 85);
  assert.deepEqual(scored.breakdown, { genreFit: 30, roomFit: 15, contactQuality: 20, swapPotential: 20 });
});
