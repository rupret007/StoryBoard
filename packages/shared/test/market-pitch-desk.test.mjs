import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const scope = {
  artistId: "band-a",
  memberId: "member-a",
  role: "member",
  market: { sprintId: "sprint-1", name: "Example City push", city: "Example City", region: "EX" },
  dateWindow: { start: "2026-06-01", end: "2026-08-31" },
  bandLocalDay: "2026-06-15",
  sender: { state: "connected", label: "band@example.test" }
};

function room(patch) {
  return {
    artistId: "band-a",
    recordId: "room-1",
    href: "/prospects#prospect-room-1",
    replyHref: null,
    approvalHref: null,
    recipientHref: null,
    opportunityHref: null,
    venueId: "venue-1",
    name: "Example Room",
    city: "Example City",
    region: "EX",
    mailbox: "booker@example.test",
    prospectStatus: "qualified",
    targetOn: null,
    opportunityStage: null,
    evidenceOn: null,
    followUpDueOn: null,
    manualReportOn: null,
    providerSentOn: null,
    gmailDraftOn: null,
    preparedPitchOn: null,
    pendingApprovalId: null,
    pendingApprovalStatus: null,
    replyOn: null,
    holdExpiresOn: null,
    onHold: false,
    confirmedBooking: false,
    optedOut: false,
    doNotContact: false,
    contactChanged: false,
    crossBandOverlap: false,
    deliveryUnconfirmed: false,
    sendFailed: false,
    campaignClosed: false,
    followUpsComplete: false,
    ...patch
  };
}

function desk(records, next = scope) {
  return shared.buildMarketPitchDesk({ scope: next, records });
}

function only(records, next = scope) {
  const result = desk(records, next);
  assert.equal(result.venues.length, 1);
  return result.venues[0];
}

test("the product question is recognized without matching a prepare-follow-up command", () => {
  assert.equal(shared.asksAboutMarketPitch("Who can we pitch in this market today, who needs a follow-up, and what is blocking the rest?"), true);
  assert.equal(shared.asksAboutMarketPitch("Who should we pitch in Example City?"), true);
  assert.equal(shared.asksAboutMarketPitch("Prepare a follow-up for Example Room"), false);
});

test("a qualified new room is ready for human review and links to that prospect", () => {
  const action = only([room({})]);
  assert.equal(action.bucket, "ready_for_review");
  assert.equal(action.evidenceKind, "qualified_prospect");
  assert.equal(action.href, "/prospects#prospect-room-1");
  assert.equal(action.recordId, "room-1");
  assert.match(action.reason, /Nothing has been sent/);
  assert.equal(action.sender, "band@example.test");
  assert.equal(desk([room({})]).externalWrites, false);
  assert.match(desk([room({})]).brief, /did not call a model/);
});

test("duplicate venue names and mailbox aliases become one action", () => {
  const result = desk([
    room({ recordId: "alias-b", href: "/prospects#prospect-alias-b", name: "The Example Room", mailbox: "booker+night@gmail.com", venueId: null }),
    room({ recordId: "alias-a", href: "/prospects#prospect-alias-a", name: "Example Room", mailbox: "booker@gmail.com", venueId: null })
  ]);
  assert.equal(result.venues.length, 1);
  assert.equal(result.venues[0].href, "/prospects#prospect-alias-a");
  assert.match(result.venues[0].reason, /same room or mailbox/i);
  assert.doesNotMatch(result.brief, /booker\+night@gmail.com/);
});

test("an old Gmail draft plus a recent manual report is not provider delivery", () => {
  const action = only([room({
    recordId: "manual-1",
    href: "/booking-campaigns#campaign-recipient-manual-1",
    recipientHref: "/booking-campaigns#campaign-recipient-manual-1",
    gmailDraftOn: "2026-05-01",
    manualReportOn: "2026-06-10",
    evidenceOn: "2026-06-10",
    followUpDueOn: "2026-06-20",
    providerSentOn: null
  })]);
  assert.equal(action.bucket, "awaiting_reply");
  assert.equal(action.evidenceKind, "manual_report");
  assert.equal(action.evidenceDate, "2026-06-10");
  assert.ok(action.states.includes("gmail_draft"));
  assert.ok(action.states.includes("manual_report"));
  assert.equal(action.states.includes("provider_send"), false);
  assert.match(action.reason, /no delivery record/);
  assert.match(action.reason, /draft did not send|not a send/i);
  assert.equal(action.href, "/booking-campaigns#campaign-recipient-manual-1");
});

test("a reply that arrives before execution blocks the approved draft", () => {
  const action = only([room({
    recordId: "reply-1",
    pendingApprovalId: "approval-1",
    pendingApprovalStatus: "approved",
    approvalHref: "/approvals#approval-approval-1",
    replyOn: "2026-06-15",
    replyHref: "/booking-inbox#reply-reply-1",
    evidenceOn: "2026-06-15",
    gmailDraftOn: "2026-06-01"
  })]);
  assert.equal(action.bucket, "blocked");
  assert.equal(action.evidenceKind, "reply");
  assert.equal(action.href, "/booking-inbox#reply-reply-1");
  assert.match(action.reason, /Do not send/);
  assert.doesNotMatch(action.action, /execute/i);
});

test("an opt-out is blocked and is not a room to pitch", () => {
  const action = only([room({ optedOut: true, evidenceOn: "2026-06-01" })]);
  assert.equal(action.bucket, "blocked");
  assert.match(action.reason, /opt-out/i);
  assert.notEqual(action.bucket, "ready_for_review");
});

test("a room with no contact needs research and is not cleared to pitch", () => {
  const action = only([room({ mailbox: null, recordId: "unknown-1", href: "/prospects#prospect-unknown-1" })]);
  assert.equal(action.bucket, "needs_research");
  assert.match(action.reason, /No booking email/);
  assert.match(action.action, /add their email/);
  assert.equal(action.href, "/prospects#prospect-unknown-1");
});

test("a disconnected sender blocks a qualified room", () => {
  const action = only([room({})], { ...scope, sender: { state: "disconnected", label: "band@example.test" } });
  assert.equal(action.bucket, "blocked");
  assert.equal(action.sender, "Disconnected");
  assert.equal(action.action, "Review the saved booking contact.");
  assert.match(action.reason, /disconnected/i);
  assert.match(action.reason, /can't go out/i);
});

test("another workspace's rows are omitted without its name or history", () => {
  const result = desk([
    room({}),
    room({
      artistId: "band-b",
      recordId: "secret-1",
      href: "/prospects#prospect-secret-1",
      name: "Secret Other Band Hall",
      mailbox: "secret@other.test",
      venueId: "venue-secret"
    })
  ]);
  assert.equal(result.venues.length, 1);
  assert.equal(result.venues[0].recordId, "room-1");
  assert.doesNotMatch(result.brief, /Secret Other Band Hall|band-b|secret@other/);
});

test("an unlinked account does not inherit rooms from a name or email", () => {
  const result = desk([room({ name: "Alex", mailbox: "alex@example.test" })], { ...scope, memberId: "" });
  assert.equal(result.state, "unlinked_member");
  assert.equal(result.venues.length, 0);
  assert.match(result.stateDetail, /not linked/);
  assert.match(result.stateDetail, /email is not used/i);
});

test("follow-up due uses the band-local day, not the UTC date of the same instant", () => {
  const sent = room({
    recordId: "due-1",
    recipientHref: "/booking-campaigns#campaign-recipient-due-1",
    href: "/booking-campaigns#campaign-recipient-due-1",
    providerSentOn: "2026-06-01",
    evidenceOn: "2026-06-01",
    followUpDueOn: "2026-06-15"
  });
  const before = only([sent], { ...scope, bandLocalDay: "2026-06-14" });
  assert.equal(before.bucket, "awaiting_reply");
  assert.notEqual(before.bucket, "follow_up_due");
  const onDay = only([sent], { ...scope, bandLocalDay: "2026-06-15" });
  assert.equal(onDay.bucket, "follow_up_due");
  assert.equal(onDay.evidenceKind, "provider_send");
  assert.equal(onDay.href, "/booking-campaigns#campaign-recipient-due-1");
  assert.match(onDay.action, /for the band to review/);
  assert.match(onDay.reason, /went out on Jun 1, 2026/);
});

test("due work is first and pitch evidence kinds stay distinct", () => {
  const result = desk([
    room({ recordId: "hold", venueId: "v-hold", name: "Hold Room", mailbox: "hold@example.test", onHold: true, holdExpiresOn: "2026-06-20", opportunityHref: "/booking?opportunity=hold#opportunity-hold", opportunityStage: "hold" }),
    room({ recordId: "booked", venueId: "v-booked", name: "Booked Room", mailbox: "booked@example.test", confirmedBooking: true, opportunityStage: "confirmed", opportunityHref: "/booking?opportunity=booked#opportunity-booked", evidenceOn: "2026-06-02" }),
    room({ recordId: "draft", venueId: "v-draft", name: "Draft Room", mailbox: "draft@example.test", gmailDraftOn: "2026-06-02", evidenceOn: "2026-06-02", recipientHref: "/booking-campaigns#campaign-recipient-draft" }),
    room({ recordId: "prepared", venueId: "v-prepared", name: "Prepared Room", mailbox: "prepared@example.test", preparedPitchOn: "2026-06-03", evidenceOn: "2026-06-03" }),
    room({ recordId: "approval", venueId: "v-approval", name: "Approval Room", mailbox: "approval@example.test", pendingApprovalId: "ap-1", pendingApprovalStatus: "pending", approvalHref: "/approvals#approval-ap-1", evidenceOn: "2026-06-04" }),
    room({ recordId: "waiting", venueId: "v-waiting", name: "Waiting Room", mailbox: "waiting@example.test", providerSentOn: "2026-06-10", evidenceOn: "2026-06-10", followUpDueOn: "2026-06-20", recipientHref: "/booking-campaigns#campaign-recipient-waiting" }),
    room({ recordId: "due", venueId: "v-due", name: "Due Room", mailbox: "due@example.test", providerSentOn: "2026-06-01", evidenceOn: "2026-06-01", followUpDueOn: "2026-06-14", recipientHref: "/booking-campaigns#campaign-recipient-due" })
  ]);
  assert.equal(result.venues[0].recordId, "due");
  assert.equal(result.venues[0].bucket, "follow_up_due");
  const byId = Object.fromEntries(result.venues.map((row) => [row.recordId, row]));
  assert.equal(byId.prepared.evidenceKind, "prepared_pitch");
  assert.equal(byId.prepared.states.includes("gmail_draft"), false);
  assert.equal(byId.approval.evidenceKind, "pending_approval");
  assert.equal(byId.approval.bucket, "ready_for_review");
  assert.match(byId.approval.reason, /has not gone out/);
  assert.equal(byId.draft.evidenceKind, "gmail_draft");
  assert.match(byId.draft.reason, /did not send/);
  assert.equal(byId.waiting.evidenceKind, "provider_send");
  assert.equal(byId.waiting.bucket, "awaiting_reply");
  assert.match(byId.waiting.reason, /No reply is recorded/);
  assert.equal(byId.hold.evidenceKind, "hold");
  assert.match(byId.hold.reason, /not a confirmed booking/);
  assert.equal(byId.booked.evidenceKind, "confirmed_booking");
  assert.match(byId.booked.reason, /confirmed booking/);
  assert.doesNotMatch(byId.booked.reason, /hold is a confirmed/);
  assert.deepEqual(result.venues.map((row) => row.bucket), [
    "follow_up_due",
    "ready_for_review",
    "ready_for_review",
    "ready_for_review",
    "awaiting_reply",
    "blocked",
    "blocked"
  ]);
});

test("an empty market is explained and is not a green light", () => {
  const result = desk([]);
  assert.equal(result.state, "empty");
  assert.equal(result.venues.length, 0);
  assert.match(result.stateDetail, /not a green light/);
  assert.equal(result.externalWrites, false);
});

test("a viewer does not receive the sender address", () => {
  const action = only([room({})], { ...scope, role: "viewer" });
  assert.equal(action.sender, null);
  assert.doesNotMatch(desk([room({})], { ...scope, role: "viewer" }).brief, /band@example\.test/);
});

test("cross-band overlap is a generic block with no other workspace identity", () => {
  const action = only([room({ crossBandOverlap: true })], { ...scope, role: "owner" });
  assert.equal(action.bucket, "blocked");
  assert.match(action.reason, /another band you own/);
  assert.doesNotMatch(action.reason, /band-b|Secret|history of/);
});

test("a grouped pitch opens the qualified record with its own contact and evidence in either order", () => {
  const alias = room({ name: "A second record", venueId: "alias", recordId: "alias", href: "/prospects#prospect-alias" });
  const chosen = room({ name: "Right room", evidenceOn: "2026-06-01" });
  for (const records of [[alias, chosen], [chosen, alias]]) {
    const action = only(records);
    assert.equal(action.bucket, "ready_for_review");
    assert.equal(action.recordId, chosen.recordId);
    assert.equal(action.venueName, chosen.name);
    assert.equal(action.href, chosen.href);
    assert.equal(action.evidenceDate, chosen.evidenceOn);
  }
  const noMail = { ...chosen, venueId: alias.venueId, mailbox: null, hasReference: true };
  const unqualified = { ...alias, prospectStatus: "discovered" };
  assert.equal(only([unqualified, noMail]).bucket, "needs_research");
  const linked = only([noMail, alias]);
  assert.equal(linked.recordId, "alias");
  assert.equal(linked.evidenceDate, null);
  assert.equal(linked.href, alias.href);
  assert.equal(only([{ ...chosen, mailbox: "not@an address" }]).bucket, "needs_research");
});

test("conflicting contacts and destinations need a decision, and a group veto still wins", () => {
  const other = room({ recordId: "other", mailbox: "elsewhere@example.test", href: "/prospects#prospect-other" });
  assert.equal(only([room({}), other]).bucket, "needs_research");
  for (const patch of [{ city: "Another City" }, { region: "NE" }]) {
    assert.equal(only([room(patch)]).bucket, "needs_research");
  }
  for (const patch of [{ optedOut: true }, { doNotContact: true }, { replyOn: "2026-06-02" },
    { confirmedBooking: true }, { onHold: true }, { deliveryUnconfirmed: true }, { sendFailed: true }]) {
    const row = only([room({ hasReference: true }), { ...other, ...patch }]);
    assert.equal(row.bucket, "blocked");
  }
});

test("returning to a grouped room follows the latest reply, including two on one day", () => {
  const older = room({ name: "A saved link", recordId: "a", hasReference: true, replyOn: "2026-06-15",
    replyReceivedAt: "2026-06-15T10:00:00.000Z", replyHref: "/booking-inbox#reply-older" });
  const newest = room({ name: "Latest contact", recordId: "z", replyOn: "2026-06-15",
    replyReceivedAt: "2026-06-15T20:00:00.000Z", replyHref: "/booking-inbox#reply-newest", href: "/prospects#prospect-z" });
  for (const rows of [[older, newest], [newest, older]]) {
    const result = only(rows);
    assert.equal(result.evidenceKind, "reply");
    assert.equal(result.venueName, newest.name);
    assert.equal(result.recordId, newest.recordId);
    assert.equal(result.href, newest.replyHref);
    assert.equal(result.evidenceDate, newest.replyOn);
    assert.equal(result.bucket, "blocked");
  }
  assert.equal(only([older, { ...newest, replyHref: null }]).href, newest.href);
});

test("a grouped confirmed booking or hold links to its own opportunity and uses its own evidence", () => {
  const alias = room({ name: "A website", recordId: "a", hasReference: true, opportunityHref: "/booking?opportunity=wrong", evidenceOn: "2026-06-15" });
  for (const flag of [{ onHold: true }, { confirmedBooking: true }]) {
    const chosen = room({ ...flag, recordId: "z", name: "Current room", evidenceOn: "2026-06-09", opportunityHref: "/booking?opportunity=right" });
    const result = only([alias, chosen]);
    assert.equal(result.bucket, "blocked");
    assert.equal(result.venueName, chosen.name);
    assert.equal(result.recordId, chosen.recordId);
    assert.equal(result.href, chosen.opportunityHref);
    assert.equal(result.evidenceDate, chosen.evidenceOn);
  }
});

test("an old follow-up deadline cannot make a newer attempt due or select its sibling's link", () => {
  const prior = room({ recordId: "a", name: "Old alias", hasReference: true, providerSentOn: "2026-06-01",
    followUpDueOn: "2026-06-12", recipientHref: "/booking-campaigns#campaign-recipient-old" });
  const last = room({ recordId: "z", name: "Latest room", providerSentOn: "2026-06-14",
    followUpDueOn: "2026-06-21", recipientHref: "/booking-campaigns#campaign-recipient-current" });
  for (const rows of [[prior, last], [last, prior]]) {
    const action = only(rows);
    assert.equal(action.bucket, "awaiting_reply");
    assert.equal(action.href, last.recipientHref);
    assert.equal(action.venueName, last.name);
    assert.equal(action.evidenceDate, last.providerSentOn);
    assert.match(action.reason, /Jun 21, 2026/);
  }
  const manual = { ...last, manualReportOn: "2026-06-15", providerSentOn: null, followUpDueOn: null };
  assert.equal(only([prior, manual]).evidenceKind, "manual_report");
  assert.equal(only([prior, manual]).bucket, "awaiting_reply");
});

test("a blocker or approval must open the record behind that decision, even without its deep link", () => {
  const alias = room({ recordId: "a", name: "Reference", hasReference: true, evidenceOn: "2026-06-15",
    href: "/prospects#prospect-a", recipientHref: "/booking-campaigns#campaign-recipient-old" });
  for (const patch of [{ sendFailed: true }, { deliveryUnconfirmed: true }, { optedOut: true }, { doNotContact: true },
    { pendingApprovalId: "review", pendingApprovalStatus: "pending", approvalHref: "/approvals#approval-review" }]) {
    const source = room({ recordId: "z", name: "Current", evidenceOn: "2026-06-12", href: "/prospects#prospect-z", ...patch });
    for (const rows of [[alias, source], [source, alias]]) {
      const action = only(rows);
      assert.equal(action.href, source.approvalHref ?? source.href);
      assert.equal(action.recordId, source.recordId);
      assert.equal(action.venueName, source.name);
      assert.equal(action.evidenceDate, source.evidenceOn);
      assert.equal(action.bucket, source.pendingApprovalId ? "ready_for_review" : "blocked");
    }
  }
});

test("a second city or state in the group needs review even when the documented room sorts first", () => {
  const preferred = room({ name: "Alpha Hall", hasReference: true });
  for (const patch of [{ city: "Different City" }, { region: "NE" }]) {
    const other = room({ name: "Beta Hall", recordId: "beta", href: "/prospects#prospect-beta", ...patch });
    for (const pair of [[preferred, other], [other, preferred]]) {
      const result = only(pair);
      assert.equal(result.bucket, "needs_research");
      assert.match(result.action, /destination/);
      assert.equal(only([...pair, room({ optedOut: true })]).bucket, "blocked");
    }
  }
});

test("a conflict discovered after drafting prevents a recommendation to approve or follow up", () => {
  for (const patch of [{ city: "Different City" }, { mailbox: "second@example.test" }]) {
    const alias = room({ recordId: "alias", href: "/prospects#prospect-alias", ...patch });
    for (const work of [
      { preparedPitchOn: "2026-06-12" }, { gmailDraftOn: "2026-06-12" },
      { pendingApprovalId: "approval", pendingApprovalStatus: "approved" },
      { providerSentOn: "2026-06-01", followUpDueOn: "2026-06-14" },
      { manualReportOn: "2026-06-01", followUpDueOn: "2026-06-14" }
    ]) {
      const active = room({ ...work, recipientHref: "/booking?tab=campaigns#campaign-recipient-active" });
      for (const pair of [[active, alias], [alias, active]]) {
        const action = only(pair);
        assert.equal(action.bucket, "needs_research");
        assert.match(action.action, patch.city ? /destination/ : /address/);
        assert.equal(action.href, active.href);
        assert.equal(only([...pair, room({ replyOn: "2026-06-14" })]).evidenceKind, "reply");
        assert.equal(only([...pair, room({ optedOut: true })]).bucket, "blocked");
      }
    }
    assert.equal(only([alias, room({ providerSentOn: "2026-06-01", followUpDueOn: "2026-06-25" })]).bucket, "awaiting_reply");
  }
});

test("the follow-up limit alone cannot turn two drafts into a send in the desk or brief", () => {
  const row = room({ gmailDraftOn: "2026-06-14", followUpsComplete: true, recipientHref: "/booking?tab=campaigns#campaign-recipient-1" });
  const action = only([row]);
  assert.equal(action.bucket, "blocked");
  assert.equal(action.evidenceKind, "unconfirmed_send");
  assert.ok(action.states.includes(action.evidenceKind));
  assert.ok(action.states.includes("gmail_draft"));
  assert.ok(!action.states.includes("provider_send"));
  assert.doesNotMatch(desk([row]).brief, /provider_send/);
});

test("every venue explains itself in plain words, with no caution ahead of the facts", () => {
  const sent = { providerSentOn: "2026-06-01", evidenceOn: "2026-06-01" };
  const reported = { manualReportOn: "2026-06-01", evidenceOn: "2026-06-01" };
  const cases = [
    { replyOn: "2026-06-02" }, { confirmedBooking: true }, { onHold: true, holdExpiresOn: "2026-06-20" }, { optedOut: true },
    { doNotContact: true }, { contactChanged: true }, { deliveryUnconfirmed: true }, { sendFailed: true }, { crossBandOverlap: true },
    { campaignClosed: true }, { followUpsComplete: true, ...sent }, { mailbox: null }, { targetOn: "2027-12-01" },
    { pendingApprovalId: "a", pendingApprovalStatus: "pending" }, { pendingApprovalId: "a", pendingApprovalStatus: "approved" },
    { ...sent, followUpDueOn: "2026-06-10" }, { ...sent, followUpDueOn: "2026-07-10" }, { ...sent },
    { ...reported, followUpDueOn: "2026-06-10" }, { ...reported, followUpDueOn: "2026-07-10" }, { gmailDraftOn: "2026-06-01" },
    { gmailDraftOn: "2026-05-01", ...reported }, { preparedPitchOn: "2026-06-01" }, {}
  ];
  for (const state of ["connected", "manual", "disconnected"]) {
    for (const patch of cases) {
      const row = only([room(patch)], { ...scope, sender: { state, label: "band@example.test" } });
      assert.doesNotMatch(`${row.action} ${row.reason}`,
        /green light|Silence|inferred|provider|human|Execution|Evidence|This list|is recorded on|\d{4}-\d{2}-\d{2}/, JSON.stringify([state, patch]));
    }
  }
});
