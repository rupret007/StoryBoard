import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const {
  NETWORK_ASKS_BY_KIND, conversationStarterDraft, networkConnectionCreateSchema, networkDraftProblems,
  networkNudgeDraft, networkTouchCreateSchema, networkWarmth, networkingNextStep, networkingPriority, splitActNames
} = shared;

const DAY = 86_400_000;
const now = new Date("2026-06-15T12:00:00.000Z");
const daysAgo = (days) => new Date(now.getTime() - days * DAY);

const baseStep = (over = {}) => ({
  status: "active", doNotContact: false, linkedVenueDoNotContact: false, email: "booker@example.com",
  optOuts: [], touches: [], recentDraftTimes: [], lastCampaignRecipientAt: null, ...over
});
const sent = (kind, at) => ({ kind, occurredAt: at, approvalStatus: "executed", executedAt: at });
const priorityInput = (over = {}) => ({
  kind: "band", reach: null, sharedVenues: [], openTheyOwe: 0, openWeOwe: 0,
  bandGenres: [], theirGenres: [], touches: [], introducedById: null, ...over
});
const starter = (over = {}) => ({
  artistName: "Rad Dad", theirName: "Bad Genes", firstName: null, kind: "band", ask: "co_bill",
  city: null, sharedVenue: null, ourNextShow: null, genreLine: null, linkUrl: null, introducedByName: null, ...over
});

test("warmth decays from the touch, ignores unsent drafts, and caps at 100", () => {
  assert.equal(networkWarmth([], now), 0);
  assert.equal(networkWarmth([{ kind: "reply_logged", occurredAt: now }], now), 30);
  assert.equal(networkWarmth([{ kind: "reply_logged", occurredAt: daysAgo(45) }], now), 15);
  assert.equal(networkWarmth(Array.from({ length: 4 }, () => ({ kind: "played_together", occurredAt: now })), now), 100);
  assert.equal(networkWarmth([{ kind: "starter_drafted", occurredAt: now, approvalStatus: "pending" }], now), 0);
  assert.equal(networkWarmth([{ kind: "nudge_drafted", occurredAt: now, approvalStatus: "approved" }], now), 0);
});

test("priority weights reach, rooms, reciprocity, genre, and a warm introducer", () => {
  const scored = networkingPriority(priorityInput({
    sharedVenues: [
      { name: "Tower Theatre", relation: "played", target: true },
      { name: "Other Room", relation: "played", target: true }
    ],
    openTheyOwe: 1, openWeOwe: 1, theirGenres: ["punk"]
  }), now);
  assert.equal(scored.parts.R, 30);
  assert.equal(scored.parts.S, 68);
  assert.equal(scored.parts.Q, 70);
  assert.equal(scored.parts.G, 50);
  assert.ok(scored.reasons.length <= 3);
  assert.equal(scored.reasons.some((line) => line.startsWith("Shares")), false);
  assert.ok(scored.reasons.includes("They owe you a slot"));
  assert.equal(networkingPriority(priorityInput({ reach: 20_000 }), now).parts.R, 100);

  const hot = networkingPriority(priorityInput({
    kind: "promoter", reach: 20_000,
    sharedVenues: Array.from({ length: 4 }, () => ({ name: "Room", relation: "books", target: true })),
    openTheyOwe: 3, openWeOwe: 3, bandGenres: ["punk"], theirGenres: ["punk"],
    touches: [{ kind: "played_together", occurredAt: now }], introducedById: "intro"
  }), now);
  assert.equal(hot.priority, 100);

  const cold = networkingPriority(priorityInput({ touches: [{ kind: "played_together", occurredAt: daysAgo(60) }] }), now);
  assert.equal(cold.goingCold, true);
  assert.ok(cold.reasons.some((line) => line.startsWith("Going cold")));
  assert.equal(networkingPriority(priorityInput({ touches: [{ kind: "played_together", occurredAt: daysAgo(20) }] }), now).goingCold, false);
  assert.equal(networkingPriority(priorityInput({ touches: [{ kind: "played_together", occurredAt: daysAgo(121) }] }), now).goingCold, false);
  assert.equal(networkingPriority(priorityInput({ touches: [{ kind: "note", occurredAt: daysAgo(60) }] }), now).goingCold, false);

  const introduced = networkingPriority(priorityInput({ introducedById: "intro", introducedByName: "Bad Genes" }), now);
  assert.equal(introduced.parts.W, 65);
  assert.ok(introduced.reasons.includes("Introduced by Bad Genes"));
  const carried = networkingPriority(priorityInput({ introducedById: "intro", introducerWarmth: 100 }), now);
  assert.ok(carried.parts.W > 65);
  assert.equal(networkingPriority(priorityInput({ introducedById: "intro", introducerWarmth: 0 }), now).parts.W, 65);
  assert.equal(networkingPriority(priorityInput({ bandGenres: ["Punk"], theirGenres: ["punk", "garage"] }), now).parts.G, 100);
});

test("next step follows the nudge rules in order", () => {
  assert.deepEqual(networkingNextStep(baseStep({ status: "suggested" }), now), { state: "stop", reason: "suggested" });
  assert.deepEqual(networkingNextStep(baseStep({ status: "archived" }), now), { state: "stop", reason: "archived" });
  assert.deepEqual(networkingNextStep(baseStep({ doNotContact: true }), now), { state: "stop", reason: "do_not_contact" });
  assert.deepEqual(networkingNextStep(baseStep({ linkedVenueDoNotContact: true }), now), { state: "stop", reason: "do_not_contact" });
  assert.deepEqual(networkingNextStep(baseStep({ optOuts: [{ kind: "email", value: "booker@example.com" }] }), now), { state: "stop", reason: "opt_out" });
  assert.deepEqual(networkingNextStep(baseStep({ optOuts: [{ kind: "domain", value: "example.com" }] }), now), { state: "stop", reason: "opt_out" });
  assert.deepEqual(networkingNextStep(baseStep({ email: null }), now), { state: "wait", reason: "no_email" });
  assert.deepEqual(networkingNextStep(baseStep({ touches: [{ kind: "starter_drafted", occurredAt: now, approvalStatus: "pending" }] }), now), { state: "wait", reason: "draft_waiting" });
  assert.equal(networkingNextStep(baseStep({ touches: [{ kind: "starter_drafted", occurredAt: now, approvalStatus: "executing" }] }), now).reason, "draft_waiting");

  const recent = [0, 1, 2, 3, 4].map((days) => daysAgo(days));
  const capped = networkingNextStep(baseStep({ recentDraftTimes: recent }), now);
  assert.equal(capped.state, "wait");
  assert.equal(capped.reason, "weekly_cap");
  assert.equal(capped.until.toISOString(), new Date(daysAgo(4).getTime() + 7 * DAY).toISOString());

  const pitched = networkingNextStep(baseStep({ lastCampaignRecipientAt: daysAgo(13) }), now);
  assert.equal(pitched.reason, "booking_pitch_recent");
  assert.equal(networkingNextStep(baseStep({ lastCampaignRecipientAt: daysAgo(15) }), now).reason, "first");
  assert.deepEqual(networkingNextStep(baseStep(), now), { state: "starter", reason: "first" });
  assert.deepEqual(networkingNextStep(baseStep({
    touches: [sent("starter_drafted", daysAgo(5)), { kind: "reply_logged", occurredAt: daysAgo(1) }]
  }), now), { state: "starter", reason: "they_replied" });
  assert.equal(networkingNextStep(baseStep({ touches: [sent("starter_drafted", daysAgo(10))] }), now).state, "nudge");
  const soon = networkingNextStep(baseStep({ touches: [sent("starter_drafted", daysAgo(9))] }), now);
  assert.equal(soon.reason, "too_soon");
  assert.equal(soon.until.toISOString(), new Date(daysAgo(9).getTime() + 10 * DAY).toISOString());
  const resting = networkingNextStep(baseStep({
    touches: [sent("starter_drafted", daysAgo(20)), sent("nudge_drafted", daysAgo(10))]
  }), now);
  assert.equal(resting.reason, "resting");
  assert.equal(resting.until.toISOString(), new Date(daysAgo(10).getTime() + 90 * DAY).toISOString());
  assert.deepEqual(networkingNextStep(baseStep({
    touches: [sent("starter_drafted", daysAgo(100)), sent("nudge_drafted", daysAgo(90))]
  }), now), { state: "starter", reason: "rested" });
  assert.deepEqual(networkingNextStep(baseStep({
    touches: [sent("starter_drafted", daysAgo(40)), sent("starter_drafted", daysAgo(20)), sent("starter_drafted", daysAgo(1))]
  }), now), { state: "stop", reason: "no_response_3x" });
});

test("splitActNames keeps band-name punctuation and drops our own name", () => {
  assert.deepEqual(splitActNames("Bad Genes w/ Rad Dad, Low Fi", "Rad Dad"), ["Bad Genes", "Low Fi"]);
  assert.deepEqual(splitActNames("Tom & the Cats", "Rad Dad"), ["Tom & the Cats"]);
  assert.deepEqual(splitActNames("Tribute Night | Karaoke, Bad Genes, Bad Genes", "Rad Dad"), ["Bad Genes"]);
  assert.deepEqual(splitActNames("Open Mic with Rad Dad", "rad dad"), []);
});

test("conversation starters use only the facts they were given and pass the copy lint", () => {
  for (const [kind, asks] of Object.entries(NETWORK_ASKS_BY_KIND)) {
    for (const ask of asks) {
      const draft = conversationStarterDraft(starter({
        kind, ask, city: "Oklahoma City", genreLine: "a punk band", linkUrl: "https://example.com/rad-dad",
        sharedVenue: { name: "Tower Theatre", when: "recently" },
        ourNextShow: { dayLabel: "June 16", venueName: "Tower Theatre", city: "Oklahoma City" },
        sceneRole: kind === "scene" ? "podcast" : null
      }));
      assert.ok(draft.subject.trim());
      assert.ok(draft.body.trim());
      assert.doesNotMatch(`${draft.subject}\n${draft.body}`, /undefined|null|\$\{/);
      assert.deepEqual(networkDraftProblems(draft), []);
    }
  }
  const bare = conversationStarterDraft(starter());
  assert.equal(bare.subject, "Rad Dad + Bad Genes?");
  assert.doesNotMatch(bare.body, /undefined|null|\$\{|around |Saw you|said we|https:/);
  const introduced = conversationStarterDraft(starter({ introducedByName: "Jeff", sharedVenue: { name: "Tower Theatre", when: "recently" } }));
  assert.match(introduced.body, /Jeff said we should say hi/);
  assert.doesNotMatch(introduced.body, /Saw you played/);
  const opener = conversationStarterDraft(starter({
    ask: "opener", ourNextShow: { dayLabel: "June 16", venueName: "Tower Theatre", city: "Oklahoma City" }
  }));
  assert.match(opener.body, /Tower Theatre on June 16/);
  assert.match(conversationStarterDraft(starter({ ask: "opener" })).body, /If you ever need an opener/);
  const nudge = networkNudgeDraft({ artistName: "Rad Dad", theirName: "Bad Genes", firstName: null, kind: "band", starterSubject: "Rad Dad + Bad Genes?" });
  assert.equal(nudge.subject, "Re: Rad Dad + Bad Genes?");
  assert.match(nudge.body, /No pressure either way/);
  assert.deepEqual(networkDraftProblems(nudge), []);
  const shoot = conversationStarterDraft(starter({ kind: "scene", ask: "feature", sceneRole: "photographer" }));
  assert.match(shoot.body, /shoot a show/);
});

test("connection DTOs reject mixed contacts, the wrong role, http, opt-out on a note, and unknown keys", () => {
  const contact = { fullName: "Jeff", email: "jeff@example.com" };
  assert.equal(networkConnectionCreateSchema.safeParse({ kind: "band", name: "Bad Genes", contactId: "contact-1", contact }).success, false);
  assert.equal(networkConnectionCreateSchema.safeParse({ kind: "band", name: "Bad Genes", sceneRole: "podcast" }).success, false);
  assert.equal(networkConnectionCreateSchema.safeParse({ kind: "band", name: "Bad Genes", link: "http://example.com" }).success, false);
  assert.equal(networkConnectionCreateSchema.safeParse({ kind: "band", name: "Bad Genes", extra: true }).success, false);
  assert.equal(networkTouchCreateSchema.safeParse({ kind: "note", occurredOn: "2026-06-15", summary: "Said hi", optOut: true }).success, false);
  assert.equal(networkConnectionCreateSchema.safeParse({ kind: "scene", name: "Local Hour", sceneRole: "podcast", link: "https://example.com/show" }).success, true);
});
