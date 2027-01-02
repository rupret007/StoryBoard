import assert from "node:assert/strict";
import test from "node:test";
import {
  BOOKING_MAX_FOLLOW_UPS,
  WEEKLY_REPORT_NEEDS_YOU,
  WEEKLY_REPORT_SOURCE_PREFIX,
  WEEKLY_REPORT_VERSION,
  WEEKLY_REPORT_WINDOW_DAYS,
  addWeeklyReportCounts,
  bookingCopyLintViolations,
  cadenceExhaustedWithoutReply,
  capWeeklyReportList,
  combineWeeklyReports,
  emptyWeeklyReportCounts,
  formatWeeklyReportEmail,
  formatWeeklyReportParagraph,
  normalizeWeeklyReplyIntent,
  parkUntilDate,
  parkVenueSuggestion,
  pickWeeklyNeedsYou,
  weeklyAdvanceGaps,
  weeklyReportEmailDraftSchema,
  weeklyReportSourceKey,
  weeklyReportWindow
} from "../dist/index.js";

const now = new Date("2030-06-15T17:00:00.000Z");
const zone = "America/Chicago";
const item = (kind, key, patch = {}) => ({
  kind, key, rank: 1, score: 1, title: key, detail: "do this", href: `/${kind}`, ...patch
});

test("the weekly window includes seven local calendar dates", () => {
  const window = weeklyReportWindow(now, zone);
  assert.equal(WEEKLY_REPORT_WINDOW_DAYS, 7);
  assert.equal(window.weekEnd, "2030-06-15");
  assert.equal(window.weekStart, "2030-06-09");
  assert.equal(window.since.toISOString(), "2030-06-09T05:00:00.000Z");
  assert.equal(window.until.toISOString(), "2030-06-16T05:00:00.000Z");
});

test("weekly bounds follow the band calendar across both daylight-saving transitions", () => {
  const spring = weeklyReportWindow(new Date("2030-03-16T05:15:00.000Z"), zone);
  assert.equal(spring.weekStart, "2030-03-10");
  assert.equal(spring.weekEnd, "2030-03-16");
  assert.equal(spring.since.toISOString(), "2030-03-10T06:00:00.000Z");
  assert.equal(spring.until.toISOString(), "2030-03-17T05:00:00.000Z");

  const fall = weeklyReportWindow(new Date("2030-11-09T06:15:00.000Z"), zone);
  assert.equal(fall.weekStart, "2030-11-03");
  assert.equal(fall.weekEnd, "2030-11-09");
  assert.equal(fall.since.toISOString(), "2030-11-03T05:00:00.000Z");
  assert.equal(fall.until.toISOString(), "2030-11-10T06:00:00.000Z");
});

test("a skipped local midnight starts the week at the first instant of the date", () => {
  const window = weeklyReportWindow(new Date("2018-11-10T08:00:00.000Z"), "America/Sao_Paulo");
  assert.equal(window.weekStart, "2018-11-04");
  assert.equal(window.since.toISOString(), "2018-11-04T03:00:00.000Z");
});

test("needs-you takes the first three already-ranked items and never reorders them", () => {
  const ranked = [
    item("venue_replies", "venue_replies", { title: "Read 2 venue replies", href: "/booking-inbox" }),
    item("approval_decisions", "approval_decisions", { title: "Review 1 approval", href: "/approvals" }),
    item("offer_waiting", "offer_waiting:a", { title: "Answer the offer", href: "/booking" }),
    item("overdue_tasks", "overdue_tasks", { title: "Clear overdue tasks", href: "/tasks" })
  ];
  const picked = pickWeeklyNeedsYou(ranked);
  assert.equal(WEEKLY_REPORT_NEEDS_YOU, 3);
  assert.deepEqual(picked.map((row) => row.key), ["venue_replies", "approval_decisions", "offer_waiting:a"]);
  assert.equal(picked[0].href, "/booking-inbox");
  assert.deepEqual(pickWeeklyNeedsYou([]), []);
});

test("the weekly summary uses the right forms of pitch and reply", () => {
  const openings = [0, 1, 2].map((count) => {
    const counts = emptyWeeklyReportCounts();
    counts.pitchesSent = count;
    counts.replies.interested = count;
    return formatWeeklyReportParagraph({
      artistName: "The Pines", counts, needsYou: [], stopDoing: [], upcomingAdvance: 0
    }).split(" (")[0];
  });
  assert.deepEqual(openings, [
    "This week The Pines sent 0 pitches, heard 0 replies",
    "This week The Pines sent 1 pitch, heard 1 reply",
    "This week The Pines sent 2 pitches, heard 2 replies"
  ]);
});

test("unknown reply intents collapse to unknown; known ones stay put", () => {
  assert.equal(normalizeWeeklyReplyIntent("offer"), "offer");
  assert.equal(normalizeWeeklyReplyIntent("needs_info"), "needs_info");
  assert.equal(normalizeWeeklyReplyIntent(null), "unknown");
  assert.equal(normalizeWeeklyReplyIntent("made_up"), "unknown");
});

test("advance gaps stay factual and empty when the checklist is in place", () => {
  assert.deepEqual(weeklyAdvanceGaps({
    id: "e1", title: "Example Hall", address: "1 Example St", loadInAt: now, setAt: now,
    contactId: "c1", venueName: "Example Hall", advancePacketStatus: "draft", advanceTaskCount: 4, openAdvanceTaskCount: 0
  }), []);
});

test("the weekly report names each show gap in the words of the readiness box", () => {
  const ready = {
    id: "e1", title: "Example Hall", address: "1 Example St", loadInAt: now, soundcheckAt: now, setAt: now,
    contactId: "c1", venueName: "Example Hall", locationName: null, advancePacketStatus: "draft", advanceTaskCount: 4, openAdvanceTaskCount: 0
  };
  assert.deepEqual(weeklyAdvanceGaps(ready), []);
  const cases = [
    [{ advancePacketStatus: null, advanceTaskCount: 0 }, "No advance checklist yet"],
    [{ openAdvanceTaskCount: 1 }, "1 advance job is still open"],
    [{ openAdvanceTaskCount: 2 }, "2 advance jobs are still open"],
    [{ venueName: " ", address: null }, "No venue yet"],
    [{ setAt: null }, "No set time yet"],
    [{ loadInAt: null, soundcheckAt: null }, "No arrival times yet"],
    [{ venueName: null, address: "1 Example St" }, "No venue yet"],
    [{ contactId: null }, "No show-day contact yet"]
  ];
  for (const [missing, words] of cases) assert.deepEqual(weeklyAdvanceGaps({ ...ready, ...missing }), [words]);
  const everything = weeklyAdvanceGaps({ id: "e2", title: "Example Room", openAdvanceTaskCount: 2 });
  assert.deepEqual(everything, [
    "No advance checklist yet", "2 advance jobs are still open", "No venue yet",
    "No set time yet", "No arrival times yet", "No show-day contact yet"
  ]);
  assert.doesNotMatch(everything.join("; "), /missing|not generated|day-of|open advance/i);
});

test("a venue or named place counts, an address alone does not, and either arrival time counts", () => {
  const show = { id: "e1", title: "Example Party", setAt: now, contactId: "c1", advanceTaskCount: 1 };
  assert.deepEqual(weeklyAdvanceGaps({ ...show, locationName: "Example Barn", loadInAt: now }), []);
  assert.deepEqual(weeklyAdvanceGaps({ ...show, address: "1 Example St", loadInAt: now }), ["No venue yet"]);
  assert.deepEqual(weeklyAdvanceGaps({ ...show, locationName: "Example Barn", soundcheckAt: now }), []);
});

test("a venue that used both follow-ups with no reply is parked until next season", () => {
  const pitched = {
    status: "sent", followUpCount: BOOKING_MAX_FOLLOW_UPS, followUpDueAt: now,
    contactEmail: "booker@example.com", optedOut: false, pendingFollowUpApproval: false,
    unconfirmedFollowUp: false, opportunityStage: "outreach"
  };
  assert.equal(cadenceExhaustedWithoutReply(pitched), true);
  assert.equal(cadenceExhaustedWithoutReply({ ...pitched, followUpCount: 1 }), false);
  assert.equal(cadenceExhaustedWithoutReply({ ...pitched, status: "replied" }), false);
  const closedSeason = parkUntilDate(now, zone, [1, 2]);
  assert.equal(closedSeason, "2031-01-01");
  const openNow = parkUntilDate(new Date("2030-01-15T18:00:00.000Z"), zone, [1, 2]);
  assert.equal(openNow, "2031-01-01", "open season parks until next year, not this month");
  const fallback = parkVenueSuggestion({ venueName: "Example Hall", now, zone });
  assert.equal(fallback.rePitchOn, "2030-09-13");
  assert.match(fallback.detail, /Never answered after both follow-ups/);
  assert.match(fallback.detail, /re-pitch on 2030-09-13/);
  assert.equal(fallback.href, "/venues");
});

test("combined reports add counts, keep band labels, and never mix a one-band owner", () => {
  const countsA = emptyWeeklyReportCounts();
  countsA.pitchesSent = 2;
  countsA.replies.offer = 1;
  const countsB = emptyWeeklyReportCounts();
  countsB.pitchesSent = 3;
  countsB.approvalsWaiting = 4;
  const report = (artistId, artistName, counts, needs) => ({
    version: WEEKLY_REPORT_VERSION, artistId, artistName, weekStart: "2030-06-09", weekEnd: "2030-06-15",
    zone, generatedAt: now.toISOString(), summary: "x", summarySource: "deterministic", counts,
    lists: {
      pitchesSent: [], replies: [], holdsPlaced: [], holdsExpiring: [], holdsLapsed: [],
      offers: [], confirmedShows: [], followUpsPrepared: [], approvalsWaiting: [],
      upcomingAdvance: [], dealsAccepted: [], settlementsFinalized: [], unpaidMemberShares: []
    },
    needsYou: needs, stopDoing: [], canEmailDraft: true
  });
  assert.equal(combineWeeklyReports([report("a", "Band A", countsA, [])]), null);
  const combined = combineWeeklyReports([
    report("b", "Band B", countsB, [item("overdue_tasks", "overdue_tasks", { title: "Clear 1 overdue task", href: "/tasks" })]),
    report("a", "Band A", countsA, [item("venue_replies", "venue_replies", { title: "Read 1 venue reply", href: "/booking-inbox" })])
  ], now);
  assert.deepEqual(combined.bandNames, ["Band A", "Band B"]);
  assert.equal(combined.counts.pitchesSent, 5);
  assert.equal(combined.counts.replies.offer, 1);
  assert.equal(combined.counts.approvalsWaiting, 4);
  assert.equal(combined.needsYou[0].title, "Band A: Read 1 venue reply");
  assert.equal(combined.needsYou[0].artistName, "Band A");
  assert.equal(combined.summarySource, "deterministic");
  const added = addWeeklyReportCounts(countsA, countsB);
  assert.equal(added.pitchesSent, 5);
  assert.equal(emptyWeeklyReportCounts().pitchesSent, 0);
});

test("the email draft is a review text, never a send, and names the week", () => {
  const report = {
    version: WEEKLY_REPORT_VERSION, artistId: "a", artistName: "Example Band",
    weekStart: "2030-06-09", weekEnd: "2030-06-15", zone, generatedAt: now.toISOString(),
    summary: "Quiet week.", summarySource: "deterministic", counts: emptyWeeklyReportCounts(),
    lists: {
      pitchesSent: [], replies: [], holdsPlaced: [], holdsExpiring: [], holdsLapsed: [],
      offers: [], confirmedShows: [], followUpsPrepared: [], approvalsWaiting: [],
      upcomingAdvance: [{ id: "e1", title: "Example Hall", href: "/operations/events/e1", detail: "No set time yet" }],
      dealsAccepted: [], settlementsFinalized: [], unpaidMemberShares: []
    },
    needsYou: [{ key: "venue_replies", kind: "venue_replies", title: "Read 1 venue reply", detail: "Open Booking replies.", href: "/booking-inbox" }],
    stopDoing: [parkVenueSuggestion({ venueName: "Example Room", now, zone })],
    canEmailDraft: true
  };
  report.counts.pitchesSent = 2;
  const email = formatWeeklyReportEmail(report);
  assert.match(email.subject, /Weekly manager report - Example Band/);
  assert.match(email.body, /Quiet week/);
  assert.match(email.body, /Upcoming shows with missing details:/);
  assert.match(email.body, /3 things that need you/);
  assert.match(email.body, /Read 1 venue reply/);
  assert.match(email.body, /\/booking-inbox/);
  assert.match(email.body, /Example Room/);
  assert.match(email.body, /Nothing was sent/);
  assert.equal(email.body.toLowerCase().includes("send now"), false);
  assert.deepEqual(bookingCopyLintViolations(email.subject), []);
  assert.deepEqual(bookingCopyLintViolations(email.body), []);
  assert.deepEqual(bookingCopyLintViolations(formatWeeklyReportParagraph({
    artistName: "Stalemate", counts: report.counts, needsYou: report.needsYou, stopDoing: [], upcomingAdvance: 1
  })), []);
  assert.equal(weeklyReportSourceKey("2030-06-09"), `${WEEKLY_REPORT_SOURCE_PREFIX}band:2030-06-09`);
  assert.equal(weeklyReportSourceKey("2030-06-09", "combined"), `${WEEKLY_REPORT_SOURCE_PREFIX}combined:2030-06-09`);
  assert.equal(weeklyReportEmailDraftSchema.safeParse({}).success, true);
  assert.equal(weeklyReportEmailDraftSchema.safeParse({ scope: "combined" }).success, true);
  assert.equal(weeklyReportEmailDraftSchema.safeParse({ scope: "send" }).success, false);
  assert.equal(capWeeklyReportList([1, 2, 3, 4, 5, 6, 7, 8, 9]).length, 8);
});

test("the weekly summary counts shows that need more details", () => {
  const summary = (upcomingAdvance) => formatWeeklyReportParagraph({
    artistName: "Example Band", counts: emptyWeeklyReportCounts(), needsYou: [], stopDoing: [], upcomingAdvance
  });
  assert.match(summary(1), /1 upcoming show needs more details\./);
  assert.match(summary(2), /2 upcoming shows need more details\./);
  assert.doesNotMatch(summary(0), /upcoming show/);
});
