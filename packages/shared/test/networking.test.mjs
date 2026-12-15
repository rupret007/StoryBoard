import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const {
  NETWORK_ASKS_BY_KIND, networkMarkSentSchema, networkListQuerySchema, networkPrepareSchema, conversationStarterDraft, networkConnectionCreateSchema, networkDraftNeedsComplianceFooter,
  networkDraftProblems, networkDraftVoiceProblems, networkNudgeDraft, networkTouchCreateSchema, networkWarmth,
  networkDraftClaimProblems, networkNextStepLabel, networkingExecuteGuard, networkingNextStep, networkingPriority, normalizeMailbox, splitActNames
} = shared;

const DAY = 86_400_000;
const now = new Date("2026-06-15T12:00:00.000Z");
const daysAgo = (days) => new Date(now.getTime() - days * DAY);

const baseStep = (over = {}) => ({
  status: "active", doNotContact: false, linkedVenueDoNotContact: false, email: "booker@example.com",
  optOuts: [], touches: [], recentDraftTimes: [], lastCampaignRecipientAt: null, ...over
});
const sent = (kind, at) => ({ kind, occurredAt: at, approvalStatus: "executed", executedAt: at, sentAt: at, createdAt: at });
const priorityInput = (over = {}) => ({
  kind: "band", reach: null, sharedVenues: [], openTheyOwe: 0, openWeOwe: 0,
  bandGenres: [], theirGenres: [], touches: [], introducedById: null, ...over
});
const starter = (over = {}) => ({
  artistName: "Rad Dad", signerName: "Jeff", theirName: "Bad Genes", firstName: null, kind: "band", ask: "co_bill",
  city: null, playedVenue: null, introducerName: null, openWeOwe: null, linkedShow: null, ...over
});

test("warmth decays from the touch, ignores unsent drafts, and caps at 100", () => {
  assert.equal(networkWarmth([], now), 0);
  assert.equal(networkWarmth([{ kind: "reply_logged", occurredAt: now }], now), 30);
  assert.equal(networkWarmth([{ kind: "reply_logged", occurredAt: daysAgo(45) }], now), 15);
  assert.equal(networkWarmth(Array.from({ length: 4 }, () => ({ kind: "played_together", occurredAt: now })), now), 100);
  assert.equal(networkWarmth([{ kind: "starter_drafted", occurredAt: now, approvalStatus: "pending" }], now), 0);
  assert.equal(networkWarmth([{ kind: "nudge_drafted", occurredAt: now, approvalStatus: "executed", executedAt: now }], now), 0);
  assert.equal(networkWarmth([{ kind: "starter_drafted", occurredAt: daysAgo(45), sentAt: daysAgo(45) }], now), 3);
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
  assert.equal(pitched.reason, "booking_overlap");
  assert.equal(networkingNextStep(baseStep({ lastCampaignRecipientAt: daysAgo(14) }), now).reason, "first");
  assert.equal(networkingNextStep(baseStep({ lastCampaignRecipientAt: daysAgo(15) }), now).reason, "first");
  assert.equal(networkingNextStep(baseStep({ openOutreachToMailbox: true }), now).reason, "booking_overlap");
  assert.deepEqual(networkingNextStep(baseStep(), now), { state: "starter", reason: "first" });
  assert.deepEqual(networkingNextStep(baseStep({
    touches: [sent("starter_drafted", daysAgo(5)), { kind: "reply_logged", occurredAt: daysAgo(1), outcome: "interested" }]
  }), now), { state: "starter", reason: "they_replied" });
  assert.equal(networkingNextStep(baseStep({ touches: [sent("starter_drafted", daysAgo(10))] }), now).state, "nudge");
  const boundary = networkingNextStep(baseStep({ touches: [sent("starter_drafted", new Date(now.getTime() - 10 * DAY))] }), now);
  assert.equal(boundary.state, "nudge");
  const soon = networkingNextStep(baseStep({ touches: [sent("starter_drafted", new Date(now.getTime() - 10 * DAY + 1))] }), now);
  assert.equal(soon.reason, "too_soon");
  assert.equal(networkingNextStep(baseStep({ touches: [sent("starter_drafted", daysAgo(9))] }), now).reason, "too_soon");
  assert.deepEqual(networkingNextStep(baseStep({
    touches: [sent("starter_drafted", daysAgo(20)), sent("nudge_drafted", daysAgo(10))]
  }), now), { state: "stop", reason: "ended_silent" });
  assert.equal(networkingNextStep(baseStep({
    touches: [sent("starter_drafted", daysAgo(30)), sent("nudge_drafted", daysAgo(12)), { kind: "note", occurredAt: daysAgo(1), reopensSequence: true }]
  }), now).reason, "reopened");
  assert.equal(networkingNextStep(baseStep({
    touches: [sent("starter_drafted", daysAgo(20)), { kind: "reply_logged", occurredAt: daysAgo(1), outcome: "declined" }]
  }), now).reason, "declined");
});

test("an executed note nobody marked sent fails closed in the next step and in the execute guard", () => {
  const unsent = { id: "t-unsent", kind: "starter_drafted", occurredAt: daysAgo(12), createdAt: daysAgo(12), approvalStatus: "executed", executedAt: daysAgo(12) };
  assert.deepEqual(networkingNextStep(baseStep({ touches: [unsent] }), now), { state: "wait", reason: "mark_sent_first" });
  // Once it is marked sent, the clocks run from sentAt again.
  assert.equal(networkingNextStep(baseStep({ touches: [{ ...unsent, sentAt: daysAgo(11) }] }), now).state, "nudge");
  // Unmarked sends must not reach a third draft or skip the 10-day wait.
  assert.equal(networkingNextStep(baseStep({
    touches: [unsent, { ...unsent, id: "t-unsent-2", kind: "nudge_drafted", occurredAt: daysAgo(1), createdAt: daysAgo(1) }]
  }), now).reason, "mark_sent_first");
  assert.match(networkNextStepLabel({ state: "wait", reason: "mark_sent_first" }), /Mark sent first/);
  const guard = networkingExecuteGuard({
    status: "active", doNotContact: false, linkedVenueDoNotContact: false,
    contactEmail: "jeff@gmail.com", recipientEmail: "jeff@gmail.com", optOuts: [],
    touches: [unsent, { id: "t-new", kind: "nudge_drafted", occurredAt: now, createdAt: now, approvalStatus: "approved" }],
    approvalTouchId: "t-new", draftAt: now, recentDraftTimes: [], lastCampaignRecipientAt: null, openOutreachToMailbox: false, now
  });
  assert.equal(guard.ok, false);
  assert.equal(guard.code, "mark_sent_first");
});

test("splitActNames keeps band-name punctuation and drops our own name", () => {
  assert.deepEqual(splitActNames("Bad Genes w/ Rad Dad, Low Fi", "Rad Dad"), ["Bad Genes", "Low Fi"]);
  assert.deepEqual(splitActNames("Tom & the Cats", "Rad Dad"), ["Tom & the Cats"]);
  assert.deepEqual(splitActNames("Tribute Night | Karaoke, Bad Genes, Bad Genes", "Rad Dad"), ["Bad Genes"]);
  assert.deepEqual(splitActNames("Open Mic with Rad Dad", "rad dad"), []);
});

test("network copy uses only the selected signer and current band, even for familiar names", () => {
  for (const signerName of ["Mary-Ann O'Neil", "Ren\u00e9e", null]) {
    for (const artistName of ["Rad Dad", "Stalemate", "Night Owls"]) {
      const ctx = starter({ artistName, signerName, kind: "promoter", ask: "hello", city: "Austin" });
      const signature = signerName ?? artistName;
      for (const [role, draft] of [
        ["starter", conversationStarterDraft(ctx)],
        ["nudge", networkNudgeDraft({ ...ctx, starterSubject: "Hello" })]
      ]) {
        assert.equal(draft.body.split("\n").at(-1), signature);
        assert.ok(draft.body.includes(artistName));
        assert.doesNotMatch(draft.body, /Jeff|DFW|Austin/);
        assert.deepEqual(networkDraftProblems(draft, role, signature), []);
        assert.ok(networkDraftProblems({ ...draft, body: draft.body + "\nJeff" }, role, signature).includes("signature"));
      }
    }
  }
});

test("conversation starters use only record evidence, sound like Jeff, and pass the copy lint", () => {
  const evidence = {
    playedVenue: { name: "Tower Theatre", lastSeenOn: "Jan 12" },
    introducerName: "Sam",
    openWeOwe: { what: "a slot" },
    linkedShow: { dayLabel: "June 16", venueName: "Tower Theatre", city: "Oklahoma City" }
  };
  for (const [kind, asks] of Object.entries(NETWORK_ASKS_BY_KIND)) {
    for (const ask of asks) {
      for (const facts of [{}, evidence]) {
        const draft = conversationStarterDraft(starter({
          kind, ask, city: "Oklahoma City", sceneRole: kind === "scene" ? "podcast" : null, ...facts
        }));
        assert.ok(draft.subject.trim());
        assert.ok(draft.body.trim());
        assert.doesNotMatch(`${draft.subject}\n${draft.body}`, /undefined|null|\$\{|—/);
        assert.equal(draft.body.trim().endsWith("Jeff"), true);
        assert.deepEqual(networkDraftProblems(draft, "starter", "Jeff"), [], `${kind} ${ask} ${facts.playedVenue ? "evidence" : "plain"}: ${networkDraftProblems(draft, "starter", "Jeff").join(",")}\n${draft.body}`);
        assert.deepEqual(networkDraftVoiceProblems(draft, "starter", "Jeff"), []);
      }
    }
  }
  const bare = conversationStarterDraft(starter());
  assert.equal(bare.subject, "Bad Genes and Rad Dad");
  assert.equal(bare.evidence.length, 0);
  assert.match(bare.body, /into sharing a bill sometime/);
  assert.doesNotMatch(bare.body, /Tower|Sam|said I should say hi|I saw you/);
  const introduced = conversationStarterDraft(starter({ ask: "hello", introducerName: "Sam" }));
  assert.match(introduced.body, /Sam said I should say hi/);
  assert.deepEqual(introduced.evidence, ["Introducer Sam"]);
  assert.doesNotMatch(introduced.body, /I saw you|note from the green room/);
  const venueOnly = conversationStarterDraft(starter({
    ask: "co_bill", playedVenue: { name: "Tower Theatre", lastSeenOn: "Jan 12" }
  }));
  assert.match(venueOnly.body, /I saw you at Tower Theatre on Jan 12/);
  assert.match(venueOnly.body, /into sharing a bill sometime/);
  assert.doesNotMatch(venueOnly.body, /We've got a show|want to hop on it/);
  const slotted = conversationStarterDraft(starter({
    ask: "co_bill",
    playedVenue: { name: "Tower Theatre", lastSeenOn: "Jan 12" },
    linkedShow: { dayLabel: "June 16", venueName: "Tower Theatre", city: "Oklahoma City" }
  }));
  assert.match(slotted.body, /show at Tower Theatre on June 16, want to hop on it/);
  assert.ok(slotted.evidence.some((line) => line.startsWith("Played")));
  assert.ok(slotted.evidence.some((line) => line.startsWith("Upcoming show")));
  const opener = conversationStarterDraft(starter({
    ask: "opener", linkedShow: { dayLabel: "June 16", venueName: "Tower Theatre", city: "Oklahoma City" }
  }));
  assert.match(opener.body, /show at Tower Theatre on June 16, want to open it/);
  assert.match(conversationStarterDraft(starter({ ask: "opener" })).body, /into opening a show for us sometime/);
  const nudge = networkNudgeDraft({ artistName: "Rad Dad", signerName: "Jeff", theirName: "Bad Genes", firstName: null, kind: "band", starterSubject: "Re: Bad Genes and Rad Dad" });
  assert.equal(nudge.subject, "Bad Genes and Rad Dad");
  assert.doesNotMatch(nudge.subject, /^re:/i);
  assert.match(nudge.body, /float my last message back up/);
  assert.deepEqual(networkDraftProblems(nudge, "nudge", "Jeff"), []);
  const shoot = conversationStarterDraft(starter({ kind: "scene", ask: "feature", sceneRole: "photographer" }));
  assert.match(shoot.body, /shoot shows/);
  const bad = {
    subject: "Quick synergy opportunity",
    body: "I hope this finds you well! I am reaching out to touch base about an exciting opportunity. Looking forward to it. Don't hesitate to circle back!\n\nBest regards,\nThe Team"
  };
  const flagged = networkDraftVoiceProblems(bad, "starter", "Jeff");
  assert.ok(flagged.length >= 3, flagged.join(","));
  assert.ok(flagged.some((problem) => /hope|reaching out|opportunity|signature/i.test(problem)));
});

test("drafts read like Jeff texting a peer: no meta talk, no duplicate band, one short nudge line", () => {
  const show = { dayLabel: "June 16", venueName: "Tower Theatre", city: "Oklahoma City" };
  const evidence = { playedVenue: { name: "Tower Theatre", lastSeenOn: "Jan 12" }, introducerName: "Sam", openWeOwe: { what: "a slot" }, linkedShow: show };
  const metaOrStock = /this note|no favor|i don't have|short note|plain|not offering|say so and|i can offer|if you want it|bumping|suggested I reach out|just following up|\bre:/i;
  for (const [kind, asks] of Object.entries(NETWORK_ASKS_BY_KIND)) {
    for (const ask of asks) {
      for (const firstName of [null, "Sam"]) {
        for (const facts of [{}, evidence, { linkedShow: show }, { openWeOwe: { what: "a slot" } }]) {
          const draft = conversationStarterDraft(starter({ kind, ask, firstName, sceneRole: kind === "scene" ? "blog" : null, ...facts }));
          const label = `${kind} ${ask}\n${draft.body}`;
          assert.deepEqual(networkDraftProblems(draft, "starter", "Jeff"), [], label);
          assert.doesNotMatch(draft.body, metaOrStock, label);
          assert.match(draft.body, /\n\nJeff$/, label);
        }
      }
    }
    for (const firstName of [null, "Sam"]) {
      const nudge = networkNudgeDraft({ artistName: "Rad Dad", signerName: "Jeff", theirName: "Bad Genes", firstName, kind, starterSubject: "Re: Hello" });
      assert.deepEqual(networkDraftProblems(nudge, "nudge", "Jeff"), [], `${kind} nudge\n${nudge.body}`);
      assert.doesNotMatch(`${nudge.subject}\n${nudge.body}`, /\bre:|following up|sorry|still waiting|haven'?t heard/i);
      assert.equal(nudge.body.split("\n\n").length, 3);
    }
  }

  const quiet = conversationStarterDraft(starter({ ask: "hello" }));
  assert.match(quiet.body, /^Hey,\n\nI'm Jeff with Rad Dad\./);
  assert.equal(quiet.evidence.length, 0);
  assert.doesNotMatch(quiet.body, /Tower|Sam|I saw you/);

  const stalemate = conversationStarterDraft(starter({ artistName: "Stalemate", ask: "hello" }));
  assert.match(stalemate.body, /I'm Jeff with Stalemate/);
  assert.doesNotMatch(stalemate.body, /Rad Dad|DFW/);
  const other = conversationStarterDraft(starter({ artistName: "Bad Genes", theirName: "Low Fi", ask: "hello" }));
  assert.match(other.body, /I'm Jeff with Bad Genes/);
  assert.doesNotMatch(other.body, /Stalemate|Rad Dad/);

  assert.notEqual(
    conversationStarterDraft(starter({ kind: "venue_staff", ask: "hello" })).body,
    conversationStarterDraft(starter({ kind: "scene", ask: "hello" })).body
  );
  assert.notEqual(
    conversationStarterDraft(starter({ kind: "band", ask: "hello" })).body,
    conversationStarterDraft(starter({ kind: "venue_staff", ask: "hello" })).body
  );

  for (const phrase of [
    "This note stays short.", "No favor here.", "I don't have a room to name.", "A short note, nothing big.",
    "I'm keeping this plain.", "I wanted to say hi.", "Feel free to write back.", "Let me know what you think.", "I'm writing to say hi."
  ]) {
    const flagged = networkDraftVoiceProblems({ subject: "Hello from Rad Dad", body: `Hey,\n\nI'm Jeff and I play in Rad Dad around DFW. ${phrase} Would you be into swapping shows sometime, or sharing a bill?\n\nJeff` }, "starter", "Jeff");
    assert.ok(flagged.length >= 1, phrase);
  }
});

test("compliance footer is personal-only and booking pitches stay on the old helper", () => {
  assert.equal(networkDraftNeedsComplianceFooter("band", "hello"), false);
  assert.equal(networkDraftNeedsComplianceFooter("band", "co_bill"), false);
  assert.equal(networkDraftNeedsComplianceFooter("venue_staff", "hello"), false);
  assert.equal(networkDraftNeedsComplianceFooter("scene", "hello"), false);
  assert.equal(networkDraftNeedsComplianceFooter("scene", "opener"), false);
  assert.equal(networkDraftNeedsComplianceFooter("promoter", "hello"), true);
  assert.equal(networkDraftNeedsComplianceFooter("scene", "feature"), true);
  assert.equal(networkDraftNeedsComplianceFooter("band", "feature"), true);
});

test("execute guard refuses a stale, capped, overlapping, or silent draft and ignores this approval", () => {
  const guard = (over = {}) => networkingExecuteGuard({
    status: "active", doNotContact: false, linkedVenueDoNotContact: false,
    contactEmail: "jeff@gmail.com", recipientEmail: "j.e.f.f+rad@googlemail.com", optOuts: [],
    touches: [{ id: "touch-1", kind: "starter_drafted", occurredAt: daysAgo(1), createdAt: daysAgo(1), approvalStatus: "approved" }],
    approvalTouchId: "touch-1", draftAt: daysAgo(1), recentDraftTimes: [], lastCampaignRecipientAt: null,
    openOutreachToMailbox: false, now, ...over
  });
  assert.equal(guard().ok, true);
  assert.equal(normalizeMailbox("j.e.f.f+rad@googlemail.com"), normalizeMailbox("jeff@gmail.com"));
  assert.equal(guard({ status: "archived" }).code, "archived");
  assert.equal(guard({ doNotContact: true }).code, "do_not_contact");
  assert.equal(guard({ optOuts: [{ kind: "email", value: "jeff@gmail.com" }] }).code, "opt_out");
  assert.equal(guard({ contactEmail: "other@example.com" }).code, "recipient_changed");
  assert.equal(guard({
    draftAt: daysAgo(3),
    touches: [
      { id: "touch-1", kind: "starter_drafted", occurredAt: daysAgo(3), createdAt: daysAgo(3), approvalStatus: "approved" },
      { id: "reply", kind: "met_in_person", occurredAt: daysAgo(1) }
    ]
  }).code, "stale_draft");
  assert.equal(guard({ recentDraftTimes: [0, 1, 2, 3, 4].map((days) => daysAgo(days)) }).code, "weekly_cap");
  assert.equal(guard({ recentDraftTimes: [1, 2, 3, 4].map((days) => daysAgo(days)) }).ok, true);
  assert.equal(guard({ openOutreachToMailbox: true }).code, "booking_overlap");
  assert.equal(guard({ lastCampaignRecipientAt: daysAgo(13) }).code, "booking_overlap");
  assert.equal(guard({ lastCampaignRecipientAt: daysAgo(14) }).ok, true);
  assert.equal(guard({
    touches: [
      { id: "touch-1", kind: "nudge_drafted", occurredAt: now, createdAt: now, approvalStatus: "approved" },
      sent("starter_drafted", daysAgo(2))
    ]
  }).code, "cooldown");
  assert.equal(guard({
    touches: [
      { id: "touch-1", kind: "starter_drafted", occurredAt: now, createdAt: now, approvalStatus: "approved" },
      sent("starter_drafted", daysAgo(20)),
      sent("nudge_drafted", daysAgo(5))
    ]
  }).code, "ended_silent");
});

test("execute guard refuses a reply logged the same day as the draft and never resets to a starter", () => {
  const draftAt = new Date("2026-12-14T15:00:00.000Z");
  const guard = (touches) => networkingExecuteGuard({
    status: "active", doNotContact: false, linkedVenueDoNotContact: false,
    contactEmail: "jeff@gmail.com", recipientEmail: "jeff@gmail.com", optOuts: [],
    touches: [{ id: "draft", kind: "starter_drafted", occurredAt: draftAt, createdAt: draftAt, approvalStatus: "approved" }, ...touches],
    approvalTouchId: "draft", draftAt, recentDraftTimes: [], lastCampaignRecipientAt: null, openOutreachToMailbox: false,
    now: new Date("2026-12-14T18:00:00.000Z")
  });
  assert.equal(guard([]).ok, true);
  // Entered dated 2026-12-14: occurredAt is noon UTC, before the 15:00Z draft.
  const sameDay = (kind, extra = {}) => ({
    id: "later", kind, occurredAt: new Date("2026-12-14T12:00:00.000Z"), createdAt: new Date("2026-12-14T16:00:00.000Z"), ...extra
  });
  for (const touch of [
    sameDay("reply_logged", { outcome: "interested" }),
    sameDay("reply_logged", { outcome: "asked_to_stop" }),
    sameDay("reply_logged", { outcome: "declined" }),
    sameDay("met_in_person"),
    sameDay("played_together"),
    sameDay("note", { reopensSequence: true })
  ]) {
    const result = guard([touch]);
    assert.equal(result.ok, false, `${touch.kind} ${touch.outcome ?? ""}`);
    assert.equal(result.code, "stale_draft", `${touch.kind} ${touch.outcome ?? ""}`);
  }
  // Logged before the draft on the same day: the draft already knew about it.
  assert.equal(guard([sameDay("reply_logged", { outcome: "interested", createdAt: new Date("2026-12-14T13:00:00.000Z") })]).ok, true);
  // A touch with no createdAt falls back to occurredAt.
  assert.equal(guard([{ id: "later", kind: "met_in_person", occurredAt: new Date("2026-12-15T12:00:00.000Z") }]).code, "stale_draft");
});

test("edited drafts must back introducer, slot, and venue claims with the record", () => {
  const show = { dayLabel: "June 16", venueName: "Tower Theatre", city: "Oklahoma City" };
  const none = { introducerName: null, playedVenue: null, openWeOwe: null, linkedShow: null };
  const full = { introducerName: "Sam", playedVenue: { name: "Tower Theatre", lastSeenOn: "Jan 12" }, openWeOwe: { what: "a slot" }, linkedShow: show };
  const edit = (line) => ({ subject: "Bad Genes and Rad Dad", body: `Hey,\n\nI'm Jeff, I play in Rad Dad around DFW. ${line}\n\nJeff` });

  // Every template passes with the facts it was built from, and the bare ones need none.
  for (const [kind, asks] of Object.entries(NETWORK_ASKS_BY_KIND)) {
    for (const ask of asks) {
      for (const facts of [none, full, { ...none, linkedShow: show }, { ...none, openWeOwe: { what: "a slot" } }]) {
        const draft = conversationStarterDraft(starter({ kind, ask, sceneRole: kind === "scene" ? "blog" : null, ...facts }));
        assert.deepEqual(networkDraftClaimProblems(draft, facts), [], `${kind} ${ask}\n${draft.body}`);
      }
    }
  }
  assert.deepEqual(networkDraftClaimProblems({ subject: "Bad Genes, a slot question", body: conversationStarterDraft(starter({ ask: "opener" })).body }, none), []);
  assert.deepEqual(networkDraftClaimProblems(networkNudgeDraft({ artistName: "Rad Dad", signerName: "Jeff", theirName: "Bad Genes", firstName: null, kind: "band", starterSubject: "Hello" }), none), []);

  // Introducer
  assert.equal(networkDraftClaimProblems(edit("Sam said I should say hi."), none).length, 1);
  assert.equal(networkDraftClaimProblems(edit("Sam suggested we trade shows."), none).length, 1);
  assert.deepEqual(networkDraftClaimProblems(edit("Sam said I should say hi."), full), []);
  assert.equal(networkDraftClaimProblems(edit("Alex said I should say hi."), full).length, 1);
  assert.deepEqual(networkDraftClaimProblems(edit("You said it was a good night. I said so too."), none), []);
  // Slot offers
  for (const line of ["Want a slot on our next one?", "We've got a show at Tower Theatre on June 16.", "Want to open a show with us?", "Want to hop on it?"]) {
    assert.ok(networkDraftClaimProblems(edit(line), none).length >= 1, line);
    assert.deepEqual(networkDraftClaimProblems(edit(line), { ...none, linkedShow: show }), [], line);
  }
  assert.deepEqual(networkDraftClaimProblems(edit("Want a slot on our next one?"), { ...none, openWeOwe: { what: "a slot" } }), []);
  assert.ok(networkDraftClaimProblems({ subject: "We've got a show at Tower Theatre", body: edit("Hi.").body }, none).length >= 1);
  // Venue
  assert.equal(networkDraftClaimProblems(edit("I saw you at Tower Theatre."), none).length, 1);
  assert.equal(networkDraftClaimProblems(edit("You guys played at the Rail Club."), none).length, 1);
  assert.deepEqual(networkDraftClaimProblems(edit("I saw you at Tower Theatre in January."), full), []);
  assert.equal(networkDraftClaimProblems(edit("I saw you at Club Dada."), full).length, 1);
  assert.deepEqual(networkDraftClaimProblems(edit("We played at Club Dada last month."), none), []);
  // The compliance footer is not scanned.
  assert.deepEqual(networkDraftClaimProblems({ subject: "Hello", body: `${edit("Hi.").body}\n\nReply 'unsubscribe' and we won't write again. Sam said so.` }, none), []);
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

test("a named offer needs that exact upcoming room, even with an open debt or another correct mention", () => {
  const facts = {
    introducerName: null, playedVenue: { name: "Club Dada", lastSeenOn: "Jan 12" },
    linkedShow: { venueName: "Tower Theatre", dayLabel: "June 16", city: "OKC" },
    openWeOwe: { what: "a slot" }
  };
  const check = (body, subject = "Hello", ctx = facts) => networkDraftClaimProblems({ subject, body }, ctx);
  for (const line of [
    "We've got a show at Club Dada on June 16.",
    "We have a show at Tower Theatre Annex.",
    "A slot at Club Dada? Tower Theatre is great too.",
    "Want to open a show at Club Dada?",
    "Hop on our bill at Club Dada!",
    "We’ve got a show at Tower Theatre. We have a show at Club Dada.",
    "We've got a show at Club Dada, then Tower Theatre."
  ]) {
    assert.ok(check(line).length, line);
    assert.ok(check("We've got a show at Tower Theatre.", line).length, line);
  }
  assert.ok(check("Slot at Tower Theatre?", "Hello", { ...facts, linkedShow: null }).length);
  assert.deepEqual(check("I saw you at Club Dada. We’ve got a show at TOWER   THEATRE on June 16."), []);
  assert.deepEqual(check("Want a slot?", "Hello", { ...facts, linkedShow: null }), []);
  assert.deepEqual(check("We have a show at Dan’s Silverleaf!", "Hello", {
    ...facts, linkedShow: { ...facts.linkedShow, venueName: "Dan's Silverleaf" }
  }), []);
  assert.ok(check("I saw you at Club Dada Annex.").length);
  assert.ok(check("I saw you at Trees. Club Dada is next.").length);
});

test("prepare validates the reviewed mailbox and still accepts template requests", () => {
  assert.deepEqual(networkPrepareSchema.parse({}), {});
  const expectedRecipient = "sam@example.test";
  assert.deepEqual(networkPrepareSchema.parse({ expectedRecipient }), { expectedRecipient });
  for (const value of [null, "", "sam", "sam@example.test,pat@example.test", "a".repeat(260) + "@example.test"]) {
    assert.equal(networkPrepareSchema.safeParse({ expectedRecipient: value }).success, false);
  }
});

test("network directory accepts bounded search and paging only in Everyone", () => {
  assert.deepEqual(networkListQuerySchema.parse({ view: "all", search: "  Austin  ", after: "row" }),
    { view: "all", search: "Austin", after: "row", limit: 50 });
  for (const bad of [{ search: "a" }, { view: "suggested", after: "row" }, { view: "all", search: "a".repeat(121) }, { view: "all", after: "" }]) {
    assert.equal(networkListQuerySchema.safeParse(bad).success, false);
  }
});

test("manual confirmation requires a well formed review key", () => {
  const reviewKey = "ae".repeat(32);
  assert.deepEqual(networkMarkSentSchema.parse({ reviewKey }), { reviewKey });
  assert.equal(networkMarkSentSchema.safeParse({}).success, false);
  for (const key of ["", "xyz", reviewKey + "1", null]) {
    assert.equal(networkMarkSentSchema.safeParse({ reviewKey: key }).success, false);
  }
});
