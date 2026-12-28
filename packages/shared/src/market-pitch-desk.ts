/**
 * Who can we pitch in this market today, who needs a follow-up, and what is
 * blocking the rest? Pure and deterministic. The caller supplies the selected
 * band, market, date window, band-local day, and the linked member. A name or
 * email never grants access. This function does not call a model or write mail,
 * a webhook, or a calendar.
 */
import { bandDaysBetween, bandShortDayLabel } from "./band-time";
import { normalizeMailbox } from "./booking-agent-policy";

export const MARKET_PITCH_DESK_VERSION = "market_pitch_desk_v1";
export const MARKET_PITCH_LIST_LIMIT = 40;
export const MARKET_PITCH_STALE_DAYS = 90;

export const MARKET_PITCH_BUCKETS = [
  "follow_up_due",
  "ready_for_review",
  "awaiting_reply",
  "needs_research",
  "blocked"
] as const;

export type MarketPitchBucket = (typeof MARKET_PITCH_BUCKETS)[number];

export const MARKET_PITCH_EVIDENCE = [
  "qualified_prospect",
  "prepared_pitch",
  "pending_approval",
  "gmail_draft",
  "manual_report",
  "provider_send",
  "simulation",
  "unconfirmed_send",
  "failed_send",
  "reply",
  "hold",
  "confirmed_booking"
] as const;

export type MarketPitchEvidenceKind = (typeof MARKET_PITCH_EVIDENCE)[number];

export type MarketPitchRole = "owner" | "member" | "viewer";

export type MarketPitchSenderState = "connected" | "manual" | "disconnected";

export type MarketPitchScope = {
  artistId: string;
  /** Linked performer id. Blank means the account is not linked. Never a name or email. */
  memberId: string;
  role: MarketPitchRole;
  market: { sprintId: string | null; name: string; city: string; region: string | null };
  dateWindow: { start: string | null; end: string | null };
  /** YYYY-MM-DD in the band's zone. */
  bandLocalDay: string;
  sender: { state: MarketPitchSenderState; label: string | null };
};

export type MarketPitchRecord = {
  artistId: string;
  recordId: string;
  href: string;
  replyHref: string | null;
  approvalHref: string | null;
  recipientHref: string | null;
  opportunityHref: string | null;
  venueId: string | null;
  name: string;
  city: string;
  region: string | null;
  mailbox: string | null;
  prospectStatus: "discovered" | "qualified" | "converted" | "disqualified" | null;
  targetOn: string | null;
  opportunityStage: string | null;
  evidenceOn: string | null;
  /** A saved public link can help choose between aliases. It does not verify the contact. */
  hasReference?: boolean;
  followUpDueOn: string | null;
  manualReportOn: string | null;
  providerSentOn: string | null;
  gmailDraftOn: string | null;
  preparedPitchOn: string | null;
  pendingApprovalId: string | null;
  pendingApprovalStatus: "proposed" | "pending" | "approved" | null;
  replyOn: string | null;
  /** Ordering only. Public results keep the band's calendar day. */
  replyReceivedAt?: string | null;
  blockedAttemptAt?: string | null;
  lastSentAt?: string | null;
  lastSendKind?: "provider_send" | "manual_report" | null;
  holdExpiresOn: string | null;
  onHold: boolean;
  confirmedBooking: boolean;
  optedOut: boolean;
  doNotContact: boolean;
  contactChanged: boolean;
  /** True only when the caller owns both workspaces. Never carries the other workspace. */
  crossBandOverlap: boolean;
  simulationOn?: string | null;
  originalMailboxRequired?: boolean;
  deliveryUnconfirmed: boolean;
  sendFailed: boolean;
  campaignClosed: boolean;
  followUpsComplete: boolean;
};

export type MarketPitchAction = {
  bucket: MarketPitchBucket;
  venueName: string;
  action: string;
  reason: string;
  evidenceDate: string | null;
  evidenceKind: MarketPitchEvidenceKind;
  /** Every evidence kind present. A draft is never rewritten into a send. */
  states: MarketPitchEvidenceKind[];
  /** Sender label when this role may see it. Disconnected is always named. */
  sender: string | null;
  href: string;
  recordId: string;
  stale: boolean;
};

export type MarketPitchDeskState = "ready" | "empty" | "unlinked_member" | "no_market";

export type MarketPitchDesk = {
  version: typeof MARKET_PITCH_DESK_VERSION;
  externalWrites: false;
  scope: MarketPitchScope;
  state: MarketPitchDeskState;
  stateDetail: string;
  incomplete: boolean;
  counts: Record<MarketPitchBucket, number>;
  venues: MarketPitchAction[];
  brief: string;
};

export type MarketPitchDeskInput = {
  scope: MarketPitchScope;
  records: readonly MarketPitchRecord[];
  notes?: { incomplete?: boolean; regionLeftOut?: number };
};

const BUCKET_ORDER: Record<MarketPitchBucket, number> = {
  follow_up_due: 0,
  ready_for_review: 1,
  awaiting_reply: 2,
  needs_research: 3,
  blocked: 4
};

const BUCKET_LABEL: Record<MarketPitchBucket, string> = {
  follow_up_due: "Follow-up due",
  ready_for_review: "Ready for human review",
  awaiting_reply: "Awaiting a reply",
  needs_research: "Needs research",
  blocked: "Blocked"
};

const READ_FENCE = "This read did not call a model, send mail, write a calendar event, or contact a venue.";

export function asksAboutMarketPitch(question: string) {
  const value = question.replaceAll("’", "'");
  return /\bwho (?:can|should|do) we pitch\b/i.test(value) || /\bpitch in this market\b/i.test(value);
}

function normalizeVenueName(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/['’]/g, "")
    .replace(/^(?:the|a|an)\s+/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function senderText(scope: MarketPitchScope): string | null {
  if (scope.sender.state === "disconnected") return "Disconnected";
  if (scope.role === "viewer") return null;
  if (scope.sender.state === "manual") return scope.sender.label?.trim() || "Personal mailbox";
  return scope.sender.label?.trim() || "Connected sender";
}

function dayDistance(from: string | null, to: string) {
  if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return null;
  return bandDaysBetween(from, to);
}

function stale(evidenceOn: string | null, today: string) {
  const age = dayDistance(evidenceOn, today);
  return age !== null && age > MARKET_PITCH_STALE_DAYS;
}

function outsideWindow(targetOn: string | null, window: MarketPitchScope["dateWindow"]) {
  if (!targetOn) return false;
  if (window.start && targetOn < window.start) return true;
  if (window.end && targetOn > window.end) return true;
  return false;
}

function evidenceStates(records: readonly MarketPitchRecord[]): MarketPitchEvidenceKind[] {
  const states = new Set<MarketPitchEvidenceKind>();
  for (const record of records) {
    if (record.replyOn) states.add("reply");
    if (record.confirmedBooking) states.add("confirmed_booking");
    if (record.onHold || record.holdExpiresOn) states.add("hold");
    if (record.manualReportOn) states.add("manual_report");
    if (record.simulationOn) states.add("simulation");
    if (record.deliveryUnconfirmed || (record.followUpsComplete && !record.providerSentOn && !record.manualReportOn &&
        (!record.simulationOn || record.gmailDraftOn || record.preparedPitchOn || record.pendingApprovalId))) states.add("unconfirmed_send");
    if (record.sendFailed) states.add("failed_send");
    if (record.providerSentOn) states.add("provider_send");
    if (record.gmailDraftOn) states.add("gmail_draft");
    if (record.pendingApprovalId) states.add("pending_approval");
    if (record.preparedPitchOn) states.add("prepared_pitch");
    if (record.prospectStatus === "qualified" || record.prospectStatus === "converted") states.add("qualified_prospect");
  }
  return MARKET_PITCH_EVIDENCE.filter((kind) => states.has(kind));
}

function groupRecords(records: readonly MarketPitchRecord[]) {
  const parent = records.map((_, index) => index);
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) {
      parent[cursor] = parent[parent[cursor]!]!;
      cursor = parent[cursor]!;
    }
    return cursor;
  };
  const union = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };
  const byVenue = new Map<string, number>();
  const byMail = new Map<string, number>();
  const byName = new Map<string, number>();
  records.forEach((record, index) => {
    if (record.venueId) {
      const previous = byVenue.get(record.venueId);
      if (previous !== undefined) union(previous, index);
      byVenue.set(record.venueId, index);
    }
    const mailbox = record.mailbox ? normalizeMailbox(record.mailbox) : "";
    if (mailbox.includes("@")) {
      const previous = byMail.get(mailbox);
      if (previous !== undefined) union(previous, index);
      byMail.set(mailbox, index);
    }
    const name = normalizeVenueName(record.name);
    if (name) {
      const key = `${name}|${normalizeVenueName(record.city)}`;
      const previous = byName.get(key);
      if (previous !== undefined) union(previous, index);
      byName.set(key, index);
    }
  });
  const groups = new Map<number, MarketPitchRecord[]>();
  records.forEach((record, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(record);
    groups.set(root, list);
  });
  return [...groups.values()];
}

function qualified(row: MarketPitchRecord) {
  return row.prospectStatus === "qualified" || row.prospectStatus === "converted";
}

// This read only identifies a record a person can check. Sending has separate validation.
function hasAddress(row: MarketPitchRecord) {
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(row.mailbox?.trim() ?? "");
}

function primaryRecord(records: readonly MarketPitchRecord[]) {
  return [...records].sort((left, right) =>
    Number(qualified(right)) - Number(qualified(left)) ||
    Number(hasAddress(right)) - Number(hasAddress(left)) ||
    Number(right.hasReference === true) - Number(left.hasReference === true) ||
    (right.evidenceOn ?? "").localeCompare(left.evidenceOn ?? "") ||
    left.name.localeCompare(right.name) || left.recordId.localeCompare(right.recordId)
  )[0]!;
}

// Once the venue replies, the lead under review is the one that owns the
// latest reply. A better documented alias is useful only for a new pitch.
function sourceForAction(records: readonly MarketPitchRecord[], window: MarketPitchScope["dateWindow"]) {
  const replies = records.filter(row => row.replyOn);
  if (replies.length) return replies.sort((a, b) =>
    b.replyOn!.localeCompare(a.replyOn!) ||
    (b.replyReceivedAt ?? "").localeCompare(a.replyReceivedAt ?? "") ||
    a.recordId.localeCompare(b.recordId)
  )[0]!;
  const booked = records.filter(row => row.confirmedBooking);
  if (booked.length) return primaryRecord(booked);
  const held = records.filter(row => row.onHold || row.holdExpiresOn);
  if (held.length) return held.sort((a, b) =>
    (b.holdExpiresOn ?? "").localeCompare(a.holdExpiresOn ?? "") || a.recordId.localeCompare(b.recordId)
  )[0]!;
  // A stop on any alias applies to the whole group. Keep the record that
  // caused it, even when another alias has a stronger public reference.
  for (const key of ["optedOut", "doNotContact", "contactChanged", "deliveryUnconfirmed", "sendFailed", "crossBandOverlap"] as const) {
    const blocked = records.filter(row => row[key]);
    if (!blocked.length) continue;
    if (key === "deliveryUnconfirmed" || key === "sendFailed") {
      return blocked.sort((a, b) =>
        (b.blockedAttemptAt ?? b.evidenceOn ?? "").localeCompare(a.blockedAttemptAt ?? a.evidenceOn ?? "") ||
        a.recordId.localeCompare(b.recordId)
      )[0]!;
    }
    return primaryRecord(blocked);
  }
  const closed = records.filter(row => row.campaignClosed);
  if (closed.length && !records.some(row => row.providerSentOn || row.manualReportOn || row.pendingApprovalId)) {
    return primaryRecord(closed);
  }
  const finished = records.filter(row => row.followUpsComplete);
  if (finished.length) return primaryRecord(finished);
  const pending = records.filter(row => row.pendingApprovalId);
  if (pending.length) return primaryRecord(pending);

  // Never take the earliest due day across different attempts. A later
  // report can have a different follow-up date or no date at all.
  const sent = records.filter(row => row.providerSentOn || row.manualReportOn);
  if (sent.length) return sent.sort((a, b) =>
    lastSendDay(b).localeCompare(lastSendDay(a)) ||
    (b.lastSentAt ?? "").localeCompare(a.lastSentAt ?? "") ||
    (b.manualReportOn ?? "").localeCompare(a.manualReportOn ?? "") ||
    a.recordId.localeCompare(b.recordId)
  )[0]!;
  for (const key of ["gmailDraftOn", "preparedPitchOn"] as const) {
    const dated = records.filter(row => row[key]);
    if (dated.length) return dated.sort((a, b) =>
      b[key]!.localeCompare(a[key]!) || a.recordId.localeCompare(b.recordId)
    )[0]!;
  }
  const simulations = records.filter(row => row.simulationOn);
  if (simulations.length) return primaryRecord(simulations);
  const outside = records.filter(row => outsideWindow(row.targetOn, window));
  return primaryRecord(outside.length ? outside : records);
}

function lastSendDay(row: MarketPitchRecord) {
  const provider = row.providerSentOn ?? "";
  const manual = row.manualReportOn ?? "";
  return provider > manual ? provider : manual;
}

type Decision = {
  bucket: MarketPitchBucket;
  action: string;
  reason: string;
  evidenceKind: MarketPitchEvidenceKind;
  evidenceDate: string | null;
  href: string;
  recordId: string;
};

function groupedNote(records: readonly MarketPitchRecord[]) {
  return records.length > 1 ? " Saved records for the same room or mailbox are shown together." : "";
}

function decide(records: readonly MarketPitchRecord[], scope: MarketPitchScope, main: MarketPitchRecord): Decision {
  const states = evidenceStates(records);
  const note = groupedNote(records);
  const today = scope.bandLocalDay;
  const base = (bucket: MarketPitchBucket, action: string, reason: string, evidenceKind: MarketPitchEvidenceKind, evidenceDate: string | null, href: string): Decision => ({
    bucket, action, reason: `${reason}${note}`, evidenceKind, evidenceDate, href, recordId: main.recordId
  });
  const replyOn = main.replyOn;
  if (replyOn) {
    return base("blocked", "Read their reply and decide how to answer.", "This venue wrote back. Do not send an older draft.", "reply", replyOn, main.replyHref ?? main.href);
  }
  if (main.confirmedBooking) {
    return base("blocked", "Open the confirmed booking.", "You have a confirmed booking here.", "confirmed_booking", main.evidenceOn, main.opportunityHref ?? main.href);
  }
  if (main.onHold || main.holdExpiresOn) {
    const expires = main.holdExpiresOn;
    return base("blocked", "Open the hold and confirm or release it.", `This venue is holding a date${expires ? ` through ${bandShortDayLabel(expires)}` : ""}. It is not a confirmed booking yet.`, "hold", expires ?? main.evidenceOn, main.opportunityHref ?? main.href);
  }
  if (main.optedOut) {
    return base("blocked", "Do not pitch this room.", "This address is on the band's opt-out list.", "qualified_prospect", main.evidenceOn, main.href);
  }
  if (main.doNotContact) {
    return base("blocked", "Do not pitch this room.", "This venue is marked do not contact.", states.includes("qualified_prospect") ? "qualified_prospect" : "prepared_pitch", main.evidenceOn, main.href);
  }
  if (main.contactChanged) {
    return base("blocked", "Open the pitch and review the contact before any send.", "The venue's contact changed after this pitch was written, so it may go to the wrong person.", "pending_approval", main.evidenceOn, main.approvalHref ?? main.href);
  }
  if (main.deliveryUnconfirmed) {
    return base("blocked", "Check the original mailbox before sending another pitch.", "This send is unconfirmed. Look for the message in Sent before you contact the venue again.", "unconfirmed_send", main.evidenceOn, main.recipientHref ?? main.href);
  }
  if (main.sendFailed) {
    return base("blocked", "Open the pitch and review the failed attempt.", "The email service reported a failed attempt. Check the address before trying again.", "failed_send", main.evidenceOn, main.recipientHref ?? main.href);
  }
  if (main.crossBandOverlap) {
    return base("blocked", "Resolve the overlap before pitching this mailbox.", "Someone at this address has open or recent outreach from another band you own.", "qualified_prospect", main.evidenceOn, main.href);
  }
  if (main.campaignClosed && !records.some(row => row.providerSentOn || row.manualReportOn || row.pendingApprovalId)) {
    return base("blocked", "Open the closed campaign before starting again.", "This campaign is closed.", "prepared_pitch", main.evidenceOn, main.recipientHref ?? main.href);
  }
  if (main.simulationOn && !main.providerSentOn && !main.manualReportOn && !main.gmailDraftOn && !main.preparedPitchOn && !main.pendingApprovalId) {
    return base("blocked", "Review the test pitch.", "This was a simulation. No email went out from this test.", "simulation", main.simulationOn, main.recipientHref ?? main.href);
  }
  if (main.followUpsComplete && !main.providerSentOn && !main.manualReportOn) {
    return base("blocked", "Check the original mailbox before contacting this venue.", "The follow-up limit was reached. The send history is unconfirmed.", "unconfirmed_send", null, main.recipientHref ?? main.href);
  }
  if (main.followUpsComplete) {
    return base("blocked", "Leave this one unless the band wants to start over.", "Both follow-ups are done and no reply is recorded.", main.lastSendKind ?? (main.providerSentOn ? "provider_send" : "manual_report"), main.lastSendKind === "manual_report" ? main.manualReportOn : main.providerSentOn ?? main.manualReportOn, main.recipientHref ?? main.href);
  }

  const mailbox = records.some(hasAddress);
  const { providerSentOn, manualReportOn } = main;
  const manualLatest = manualReportOn && (!providerSentOn || manualReportOn > providerSentOn ||
    (manualReportOn === providerSentOn && main.lastSendKind !== "provider_send"));
  const draftOn = main.gmailDraftOn;
  const preparedOn = main.preparedPitchOn;
  const followUpDueOn = main.followUpDueOn;
  const pending = main.pendingApprovalId ? main : null;
  const outreach = Boolean(providerSentOn || manualReportOn || draftOn || pending || preparedOn);
  if (!mailbox && !outreach) {
    return base("needs_research", "Find who books this venue and add their email.", "No booking email is saved yet.", "qualified_prospect", main.evidenceOn, main.href);
  }
  const targetOn = main.targetOn;
  if (!outreach && outsideWindow(targetOn, scope.dateWindow)) {
    return base("blocked", "Leave this room out of today's pitches.", `Its date, ${bandShortDayLabel(targetOn!)}, is outside the dates you picked for this market.`, "qualified_prospect", targetOn, main.href);
  }
  const due = Boolean(followUpDueOn && followUpDueOn <= today);
  // A draft or approval may predate a newly conflicting alias. Preserve
  // the wait after a send, but check identity before recommending outreach.
  if (pending || due || !(providerSentOn || manualReportOn)) {
    if (new Set(records.filter(hasAddress).map(row => normalizeMailbox(row.mailbox!))).size > 1) {
      return base("needs_research", "Check which address takes bookings.", "Saved contacts disagree. Confirm the right inbox before continuing.", "qualified_prospect", main.evidenceOn, main.href);
    }
    const market = scope.market;
    const city = market.city.trim().toLowerCase();
    const region = market.region?.trim().toLowerCase();
    const differentMarket = records.some(row =>
      (city && row.city.trim().toLowerCase() !== city) ||
      (region && row.region?.trim() && row.region.trim().toLowerCase() !== region)
    );
    if (differentMarket) {
      return base("needs_research", "Check the destination.", "A saved location differs from this market. Confirm where you want to play.", "qualified_prospect", main.evidenceOn, main.href);
    }
  }
  if (main.originalMailboxRequired && providerSentOn && !manualLatest) {
    return base("blocked", "Check the original mailbox for replies.", "The email service recorded this send. BandDuder cannot check that mailbox here.", "provider_send", providerSentOn, main.recipientHref ?? main.href);
  }
  if (pending) {
    if (pending.pendingApprovalStatus === "approved" && scope.sender.state === "disconnected") {
      return base("blocked", "Reconnect Gmail, then check the approved pitch.", "The band approved this pitch, but it can't go out while Gmail is disconnected.", "pending_approval", main.evidenceOn, main.approvalHref ?? main.href);
    }
    return base("ready_for_review", pending.pendingApprovalStatus === "approved" ? "Check the approved pitch and decide when it goes out." : "Read the pitch, then approve or reject it.", `${pending.pendingApprovalStatus === "approved" ? "The band approved this pitch." : "A pitch is waiting in Approvals."} It has not gone out.`, "pending_approval", main.evidenceOn, main.approvalHref ?? main.href);
  }
  if ((providerSentOn || manualReportOn) && due) {
    if (manualReportOn && manualLatest) {
      const olderDraft = draftOn && draftOn < manualReportOn ? " The older Gmail draft did not send." : "";
      return base("follow_up_due", "Check the original mailbox, then record what you find on the pitch.", `Someone marked this sent on ${bandShortDayLabel(manualReportOn)}, and it is time to follow up. BandDuder has no delivery record.${olderDraft}`, "manual_report", manualReportOn, main.recipientHref ?? main.href);
    }
    if (scope.sender.state === "disconnected") {
      return base("blocked", "Reconnect Gmail before preparing a follow-up.", "It is time to follow up, but Gmail is disconnected.", "provider_send", providerSentOn, main.recipientHref ?? main.href);
    }
    if (scope.sender.state === "manual") {
      return base("follow_up_due", "Check the original mailbox by hand.", "It is time to follow up. The band sends from a personal mailbox, so write this one there.", "provider_send", providerSentOn, main.recipientHref ?? main.href);
    }
    return base("follow_up_due", "Prepare a follow-up for the band to review.", `The pitch went out on ${bandShortDayLabel(providerSentOn!)}, and it is time to follow up.`, "provider_send", providerSentOn, main.recipientHref ?? main.href);
  }
  if (draftOn && !providerSentOn && !manualReportOn) {
    const dueNote = due ? " The follow-up date does not mean the draft was sent." : "";
    return base("ready_for_review", "Open the Gmail draft and decide whether to send it.", `A Gmail draft from ${bandShortDayLabel(draftOn)} is waiting. Creating it did not send it.${dueNote}`, "gmail_draft", draftOn, main.recipientHref ?? main.href);
  }
  if (providerSentOn && !due && !manualLatest) {
    const when = followUpDueOn ? ` Follow up on ${bandShortDayLabel(followUpDueOn)}.` : " No follow-up date is set.";
    const age = stale(providerSentOn, today) ? " That was a while ago, so check the mailbox too." : "";
    return base("awaiting_reply", "Wait for a reply or the follow-up day.", `The pitch went out on ${bandShortDayLabel(providerSentOn)}. No reply is recorded.${when}${age}`, "provider_send", providerSentOn, main.recipientHref ?? main.href);
  }
  if (manualReportOn && !due) {
    const olderDraft = draftOn && draftOn < manualReportOn ? ` The older Gmail draft did not send.` : "";
    const when = followUpDueOn ? ` Follow up on ${bandShortDayLabel(followUpDueOn)}.` : " No follow-up date is set.";
    return base("awaiting_reply", "Check the original mailbox before any further pitch.", `Someone marked this sent on ${bandShortDayLabel(manualReportOn)}. BandDuder has no delivery record.${olderDraft} No reply is recorded.${when}`, "manual_report", manualReportOn, main.recipientHref ?? main.href);
  }
  if (preparedOn) {
    return base("ready_for_review", "Read the pitch and decide whether to put it up for approval.", `A pitch was written on ${bandShortDayLabel(preparedOn)}. It has not gone out.`, "prepared_pitch", preparedOn, main.recipientHref ?? main.href);
  }
  if (!mailbox) {
    return base("needs_research", "Find who books this venue and add their email.", "No booking email is saved yet.", "qualified_prospect", main.evidenceOn, main.href);
  }
  // Never borrow an address from an unqualified alias, or a date from a different lead.
  if (!qualified(main) || !hasAddress(main)) {
    return base("needs_research", "Check the booking contact.", "Pick a qualified venue record with its own booking email before drafting.", "qualified_prospect", main.evidenceOn, main.href);
  }
  if (scope.sender.state === "disconnected") {
    return base("blocked", "Review the saved booking contact.", "Gmail is disconnected, so a pitch can't go out from here yet.", "qualified_prospect", main.evidenceOn, main.href);
  }
  const senderNote = scope.sender.state === "manual" ? " Sending uses a personal mailbox, so a person sends from Gmail after approval." : "";
  return base("ready_for_review", "Decide whether to draft a pitch for the band to review.", `Check the saved booking email before using it. Nothing has been sent.${senderNote}`, "qualified_prospect", main.evidenceOn, main.href);
}

function emptyCounts(): Record<MarketPitchBucket, number> {
  return { follow_up_due: 0, ready_for_review: 0, awaiting_reply: 0, needs_research: 0, blocked: 0 };
}

function stateCopy(scope: MarketPitchScope, state: MarketPitchDeskState, notes?: MarketPitchDeskInput["notes"]) {
  const market = scope.market.name || scope.market.city || "this market";
  const window = scope.dateWindow.start || scope.dateWindow.end
    ? ` Date window ${scope.dateWindow.start ?? "open"} to ${scope.dateWindow.end ?? "open"}.`
    : " No date window is recorded.";
  const extra = [
    notes?.incomplete ? "The list stopped at its cap, so it is not the whole market." : "",
    notes?.regionLeftOut ? `${notes.regionLeftOut} room${notes.regionLeftOut === 1 ? "" : "s"} in a different region ${notes.regionLeftOut === 1 ? "was" : "were"} left out.` : ""
  ].filter(Boolean).join(" ");
  if (state === "unlinked_member") {
    return `Your signed-in account is not linked to an active performer in this band. Ask an owner to link it in Manager → Band context. A matching name or email is not used, and no rooms are listed until then. ${READ_FENCE}`;
  }
  if (state === "no_market") {
    return `No active market sprint or home city is recorded. Open Local booking pushes and name the market. This is not a list of rooms to pitch. ${READ_FENCE}`;
  }
  if (state === "empty") {
    const sender = scope.sender.state === "disconnected" ? " Gmail is disconnected, so nothing here is ready to send." : "";
    return `No rooms are recorded in ${market} on ${scope.bandLocalDay}.${window}${sender} An empty list is not a green light to pitch, and it does not mean every room was checked. ${extra} ${READ_FENCE}`.replace(/\s+/g, " ").trim();
  }
  const sender = scope.sender.state === "disconnected" ? " Gmail is disconnected." : scope.sender.state === "manual" ? " The sender is a personal mailbox." : "";
  return `${market} on ${scope.bandLocalDay} (band-local day).${window}${sender} ${extra} ${READ_FENCE}`.replace(/\s+/g, " ").trim();
}

function briefFor(scope: MarketPitchScope, detail: string, venues: readonly MarketPitchAction[]) {
  const lines = [
    detail,
    ...venues.map((venue) => {
      const sender = venue.sender ? ` Sender: ${venue.sender}.` : "";
      return `• ${venue.venueName} - ${BUCKET_LABEL[venue.bucket]}. ${venue.action} ${venue.reason} Evidence: ${venue.evidenceKind}${venue.evidenceDate ? ` ${venue.evidenceDate}` : " with no evidence date"}.${sender} Record: ${venue.href}`;
    })
  ];
  return lines.join("\n");
}

/** Classify recorded rooms. Missing evidence stays missing. Nothing is sent. */
export function buildMarketPitchDesk(input: MarketPitchDeskInput): MarketPitchDesk {
  const scope = input.scope.role === "viewer"
    ? { ...input.scope, sender: { ...input.scope.sender, label: null } }
    : input.scope;
  const counts = emptyCounts();
  const blank = (state: MarketPitchDeskState): MarketPitchDesk => {
    const stateDetail = stateCopy(scope, state, input.notes);
    return {
      version: MARKET_PITCH_DESK_VERSION,
      externalWrites: false,
      scope,
      state,
      stateDetail,
      incomplete: Boolean(input.notes?.incomplete),
      counts,
      venues: [],
      brief: briefFor(scope, stateDetail, [])
    };
  };
  if (!scope.memberId.trim() || !scope.artistId.trim()) return blank("unlinked_member");
  if (!scope.market.city.trim() && !scope.market.sprintId) return blank("no_market");
  const own = input.records.filter((record) => record.artistId === scope.artistId);
  if (!own.length) return blank("empty");
  const actions = groupRecords(own).map((records) => {
    const source = sourceForAction(records, scope.dateWindow);
    const decision = decide(records, scope, source);
    const evidenceDate = decision.evidenceDate;
    const action: MarketPitchAction = {
      ...decision,
      venueName: source.name,
      states: evidenceStates(records),
      sender: source.originalMailboxRequired ? null : senderText(scope),
      stale: stale(evidenceDate, scope.bandLocalDay)
    };
    return action;
  }).sort((left, right) => BUCKET_ORDER[left.bucket] - BUCKET_ORDER[right.bucket]
    || left.venueName.localeCompare(right.venueName)
    || left.recordId.localeCompare(right.recordId));
  const hidden = Math.max(0, actions.length - MARKET_PITCH_LIST_LIMIT);
  const venues = actions.slice(0, MARKET_PITCH_LIST_LIMIT);
  for (const venue of venues) counts[venue.bucket] += 1;
  const notes = { ...input.notes, incomplete: Boolean(input.notes?.incomplete) || hidden > 0 };
  const stateDetail = `${stateCopy(scope, "ready", notes)}${hidden ? ` ${hidden} more grouped room${hidden === 1 ? "" : "s"} ${hidden === 1 ? "is" : "are"} not shown.` : ""}`.replace(/\s+/g, " ").trim();
  return {
    version: MARKET_PITCH_DESK_VERSION,
    externalWrites: false,
    scope,
    state: "ready",
    stateDetail,
    incomplete: Boolean(notes.incomplete),
    counts,
    venues,
    brief: briefFor(scope, stateDetail, venues)
  };
}
