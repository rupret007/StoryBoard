/**
 * Networking intel v1: people worth knowing who are not rooms (bands,
 * promoters, venue staff, scene connectors). Everything here is pure: `now`
 * is passed in and nothing reads or writes. Every message built from this is a
 * draft behind an approval; nothing here sends.
 */
import { z } from "zod";
import { bookingCopyLintViolations } from "./booking-cadence";
import { isBookingOptedOut, normalizeMailbox, type BookingOptOut } from "./booking-agent-policy";

const DAY_MS = 86_400_000;

export const NETWORK_NUDGE_AFTER_DAYS = 10;
export const NETWORK_WEEKLY_DRAFT_CAP = 5;
/** Confirmed sends (starter + its one nudge) with no answer. Then the sequence ends. */
export const NETWORK_MAX_UNANSWERED_SENDS = 2;
export const NETWORK_BOOKING_OVERLAP_DAYS = 14;
export const NETWORK_SOURCE_KEY_PREFIX = "network:";

export const NETWORK_KINDS = ["band", "promoter", "venue_staff", "scene"] as const;
export const NETWORK_ASKS = ["hello", "co_bill", "show_trade", "opener", "feature"] as const;
export const NETWORK_SCENE_ROLES = ["podcast", "radio", "photographer", "fb_group", "blog", "other"] as const;
export const NETWORK_VENUE_RELATIONS = ["played", "works", "books"] as const;
export type NetworkKind = (typeof NETWORK_KINDS)[number];
export type NetworkAskValue = (typeof NETWORK_ASKS)[number];
export type NetworkSceneRole = (typeof NETWORK_SCENE_ROLES)[number];
export type NetworkVenueRelation = (typeof NETWORK_VENUE_RELATIONS)[number];
export type NetworkTouchKindValue = "starter_drafted" | "nudge_drafted" | "reply_logged" | "met_in_person" | "played_together" | "note";
export const NETWORK_REPLY_OUTCOMES = ["interested", "declined", "asked_to_stop"] as const;
export type NetworkReplyOutcome = (typeof NETWORK_REPLY_OUTCOMES)[number];

export const NETWORK_KIND_LABELS: Record<NetworkKind, string> = {
  band: "Band", promoter: "Promoter", venue_staff: "Venue staff", scene: "Scene"
};
export const NETWORK_ASK_LABELS: Record<NetworkAskValue, string> = {
  hello: "Say hello", co_bill: "Share a bill", show_trade: "Trade shows", opener: "Offer an opening slot", feature: "Feature us"
};

/** Asks that make sense per kind. The first is the default. */
export const NETWORK_ASKS_BY_KIND: Record<NetworkKind, readonly NetworkAskValue[]> = {
  band: ["co_bill", "show_trade", "opener", "hello"],
  promoter: ["hello"],
  venue_staff: ["hello"],
  scene: ["feature", "hello"]
};

export function defaultNetworkAsk(kind: NetworkKind): NetworkAskValue {
  return NETWORK_ASKS_BY_KIND[kind][0]!;
}

/** NFKC, trim, lowercase, single spaces. The dedupe key for a connection name. */
export const networkNameKey = (name: string) => name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

// ---------------------------------------------------------------------------
// Source keys
// ---------------------------------------------------------------------------

export function networkSourceKey(connectionId: string, touchId: string) {
  return `${NETWORK_SOURCE_KEY_PREFIX}${connectionId}:${touchId}`;
}

export function parseNetworkSourceKey(value: string | null | undefined): { connectionId: string; touchId: string } | null {
  if (!value?.startsWith(NETWORK_SOURCE_KEY_PREFIX)) return null;
  const match = /^network:([^:]+):([^:]+)$/.exec(value);
  return match ? { connectionId: match[1]!, touchId: match[2]! } : null;
}

// ---------------------------------------------------------------------------
// Warmth
// ---------------------------------------------------------------------------

export type NetworkTouchInput = {
  id?: string | undefined;
  kind: NetworkTouchKindValue;
  occurredAt: Date;
  /** Outbound touches only: the linked approval's status. */
  approvalStatus?: string | null | undefined;
  /** When the Gmail draft approval executed. Clocks do not use this. */
  executedAt?: Date | null | undefined;
  /** Person confirmed the note was sent. Outbound clocks use this. */
  sentAt?: Date | null | undefined;
  createdAt?: Date | undefined;
  outcome?: NetworkReplyOutcome | null | undefined;
  /** A note that starts the sequence again. The summary is the reason. */
  reopensSequence?: boolean | undefined;
};

const WEIGHTS: Record<NetworkTouchKindValue, number> = {
  played_together: 45, met_in_person: 35, reply_logged: 30, note: 8, starter_drafted: 6, nudge_drafted: 6
};

export const isOutboundTouch = (kind: NetworkTouchKindValue) => kind === "starter_drafted" || kind === "nudge_drafted";
export const isInboundTouch = (kind: NetworkTouchKindValue) =>
  kind === "reply_logged" || kind === "met_in_person" || kind === "played_together";
export const OPEN_APPROVAL_STATUSES = ["proposed", "pending", "approved"] as const;

/** An outbound touch still owns the one open draft: waiting, approved, or mid-execution. */
export function approvalBlocksDraft(status: string | null | undefined) {
  return status === "executing" || (OPEN_APPROVAL_STATUSES as readonly string[]).includes(status ?? "");
}

/**
 * An outbound touch whose approval executed but nobody confirmed the send.
 * It may be a real send, so it fails closed: no new draft until "Mark sent".
 */
export function isExecutedUnsentTouch(touch: NetworkTouchInput) {
  return isOutboundTouch(touch.kind) && touch.approvalStatus === "executed" && !touch.sentAt;
}

/** When a touch counts from. Outbound notes count only after a person marks them sent. */
export function touchEffectiveAt(touch: NetworkTouchInput): Date | null {
  if (!isOutboundTouch(touch.kind)) return touch.occurredAt;
  return touch.sentAt ?? null;
}

/**
 * Instant that counts toward the weekly draft cap.
 * A confirmed send uses sentAt. An unsent draft uses createdAt and nothing else.
 */
export function networkDraftCapInstant(touch: NetworkTouchInput): Date | null {
  if (!isOutboundTouch(touch.kind)) return null;
  if (touch.sentAt) return touch.sentAt;
  return touch.createdAt ?? null;
}

function warmthAt(touches: readonly NetworkTouchInput[], at: Date) {
  let sum = 0;
  for (const touch of touches) {
    const when = touchEffectiveAt(touch);
    if (!when) continue;
    if (when.getTime() > at.getTime()) continue;
    const ageDays = Math.max(0, (at.getTime() - when.getTime()) / DAY_MS);
    sum += WEIGHTS[touch.kind] * 2 ** (-ageDays / 45);
  }
  return Math.min(100, Math.round(sum));
}

function lastCountedTouchAt(touches: readonly NetworkTouchInput[]): Date | null {
  let latest: Date | null = null;
  for (const touch of touches) {
    const when = touchEffectiveAt(touch);
    if (when && (!latest || when > latest)) latest = when;
  }
  return latest;
}

/** 0-100, computed on read. Decays with a 45-day half-life. */
export function networkWarmth(touches: readonly NetworkTouchInput[], now: Date): number {
  return warmthAt(touches, now);
}

export type WarmthBand = "hot" | "warm" | "cool" | "new";
export function networkWarmthBand(warmth: number, hasCountedTouches: boolean): WarmthBand {
  if (warmth >= 60) return "hot";
  if (warmth >= 30) return "warm";
  if (warmth >= 1) return "cool";
  return hasCountedTouches ? "cool" : "new";
}

export const WARMTH_BAND_LABELS: Record<WarmthBand, string> = { hot: "Hot", warm: "Warm", cool: "Cool", new: "New" };

// ---------------------------------------------------------------------------
// Priority
// ---------------------------------------------------------------------------

const KIND_MULT: Record<NetworkKind, number> = { promoter: 1.1, band: 1, venue_staff: 0.95, scene: 0.85 };

export type NetworkSharedVenue = { name: string; relation: NetworkVenueRelation; target: boolean };

export type NetworkPriorityInput = {
  kind: NetworkKind;
  reach: number | null;
  /** Linked venues that are a target (open booking, warm/regular tier, or active sprint city). */
  sharedVenues: readonly NetworkSharedVenue[];
  openTheyOwe: number;
  openWeOwe: number;
  bandGenres: readonly string[];
  theirGenres: readonly string[];
  touches: readonly NetworkTouchInput[];
  introducedById: string | null;
  introducedByName?: string | null;
  /**
   * Warmth of the person who introduced them, when we have counted touches for
   * that person. With no touches of our own, a warmer introducer lifts the
   * prior above 65. A cool introducer never drops it below 65.
   */
  introducerWarmth?: number | null;
};

export type NetworkPriority = {
  priority: number;
  warmth: number;
  parts: { R: number; S: number; Q: number; G: number; W: number };
  reasons: string[];
  goingCold: boolean;
};

const lowerSet = (values: readonly string[]) => new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean));

export function networkingPriority(input: NetworkPriorityInput, now: Date): NetworkPriority {
  const warmth = warmthAt(input.touches, now);
  const lastTouch = lastCountedTouchAt(input.touches);
  const R = input.reach == null ? 30 : Math.min(100, Math.round(100 * Math.log10(1 + Math.max(0, input.reach)) / Math.log10(20001)));
  const targetShared = input.sharedVenues.filter((venue) => venue.target).length;
  const otherShared = input.sharedVenues.length - targetShared;
  const S = Math.min(100, 34 * targetShared + 12 * otherShared);
  const Q = Math.min(100, 40 * input.openTheyOwe + 30 * input.openWeOwe);
  const band = lowerSet(input.bandGenres);
  const theirs = lowerSet(input.theirGenres);
  const common = [...band].filter((genre) => theirs.has(genre));
  const G = band.size === 0 || theirs.size === 0 ? 50 : Math.round(100 * common.length / Math.min(band.size, theirs.size));
  let W = !lastTouch ? (input.introducedById ? 65 : 40) : warmth;
  if (!lastTouch && input.introducedById && input.introducerWarmth != null && Number.isFinite(input.introducerWarmth)) {
    const carried = Math.max(0, Math.min(100, input.introducerWarmth));
    W = Math.min(100, Math.max(65, Math.round(65 + 0.35 * (carried - 40))));
  }

  const peak = lastTouch ? warmthAt(input.touches, lastTouch) : 0;
  const daysSince = lastTouch ? Math.floor((now.getTime() - lastTouch.getTime()) / DAY_MS) : 0;
  const goingCold = Boolean(lastTouch) && peak >= 40 && warmth < 0.6 * peak && daysSince >= 30 && daysSince <= 120;

  const base = 0.2 * R + 0.2 * S + 0.2 * Q + 0.15 * G + 0.25 * W;
  const bonus = (goingCold ? 15 : 0) + (input.introducedById ? 5 : 0);
  const priority = Math.max(0, Math.min(100, Math.round(KIND_MULT[input.kind] * base + bonus)));

  const candidates: { score: number; line: string }[] = [];
  if (goingCold) candidates.push({ score: 100, line: `Going cold: last talked ${daysSince} days ago` });
  const room = [...input.sharedVenues].sort((a, b) => Number(b.target) - Number(a.target))[0];
  if (room) {
    const verb = room.relation === "played" ? "Played" : room.relation === "works" ? "Works at" : "Books at";
    candidates.push({ score: 0.2 * S, line: `${verb} ${room.name}${room.target ? " (a room you're working)" : ""}` });
  }
  if (input.openTheyOwe > 0) candidates.push({ score: 0.2 * Math.min(100, 40 * input.openTheyOwe), line: input.openTheyOwe === 1 ? "They owe you a slot" : `They owe you ${input.openTheyOwe} things` });
  if (input.openWeOwe > 0) candidates.push({ score: 0.2 * Math.min(100, 30 * input.openWeOwe), line: input.openWeOwe === 1 ? "You owe them one" : `You owe them ${input.openWeOwe} things` });
  if (common.length) candidates.push({ score: 0.15 * G, line: `Shares ${common.slice(0, 2).join(" and ")}` });
  if (input.introducedById) candidates.push({ score: 30, line: input.introducedByName ? `Introduced by ${input.introducedByName}` : "Introduced by someone in your network" });
  if (input.reach != null && R >= 60) candidates.push({ score: 0.2 * R, line: `Reach about ${input.reach.toLocaleString("en-US")}` });
  candidates.sort((a, b) => b.score - a.score);
  const reasons = candidates.slice(0, 3).map((candidate) => candidate.line);
  if (!reasons.length) reasons.push(lastTouch ? `Last talked ${daysSince} days ago` : "No conversation yet");
  return { priority, warmth, parts: { R, S, Q, G, W }, reasons, goingCold };
}

// ---------------------------------------------------------------------------
// Next step and nudge policy
// ---------------------------------------------------------------------------

export type NextStep =
  | { state: "starter"; reason: "first" | "they_replied" | "reopened" }
  | { state: "nudge"; dueSince: Date }
  | { state: "wait"; reason: "no_email" | "draft_waiting" | "mark_sent_first" | "weekly_cap" | "booking_overlap" | "too_soon"; until?: Date }
  | { state: "stop"; reason: "suggested" | "archived" | "do_not_contact" | "opt_out" | "ended_silent" | "declined" };

export type NextStepInput = {
  status: "suggested" | "active" | "archived";
  doNotContact: boolean;
  /** A linked venue (venue_staff / books) is marked do not contact. */
  linkedVenueDoNotContact: boolean;
  email: string | null;
  optOuts: readonly BookingOptOut[];
  touches: readonly NetworkTouchInput[];
  /** Cap instants for this band (sentAt for sends, createdAt for unsent drafts). */
  recentDraftTimes: readonly Date[];
  /** Latest booking delivery or first-pitch timestamp for this mailbox. Not a recipient createdAt. */
  lastCampaignRecipientAt: Date | null;
  /** Another open outreach approval already addresses this mailbox. */
  openOutreachToMailbox?: boolean | undefined;
};

const sequenceReset = (touch: NetworkTouchInput) =>
  isInboundTouch(touch.kind) || (touch.kind === "note" && touch.reopensSequence === true);

export function networkingNextStep(c: NextStepInput, now: Date): NextStep {
  if (c.status === "suggested") return { state: "stop", reason: "suggested" };
  if (c.status === "archived") return { state: "stop", reason: "archived" };
  if (c.doNotContact || c.linkedVenueDoNotContact) return { state: "stop", reason: "do_not_contact" };
  if (c.email && isBookingOptedOut(c.email, c.optOuts)) return { state: "stop", reason: "opt_out" };
  if (!c.email) return { state: "wait", reason: "no_email" };
  if (c.touches.some(isExecutedUnsentTouch)) return { state: "wait", reason: "mark_sent_first" };
  if (c.touches.some((touch) => isOutboundTouch(touch.kind) && approvalBlocksDraft(touch.approvalStatus))) {
    return { state: "wait", reason: "draft_waiting" };
  }
  const windowStart = now.getTime() - 7 * DAY_MS;
  const recent = c.recentDraftTimes.filter((at) => at.getTime() > windowStart).sort((a, b) => a.getTime() - b.getTime());
  if (recent.length >= NETWORK_WEEKLY_DRAFT_CAP) {
    return { state: "wait", reason: "weekly_cap", until: new Date(recent[0]!.getTime() + 7 * DAY_MS) };
  }
  if (c.openOutreachToMailbox) return { state: "wait", reason: "booking_overlap" };
  if (c.lastCampaignRecipientAt && now.getTime() - c.lastCampaignRecipientAt.getTime() < NETWORK_BOOKING_OVERLAP_DAYS * DAY_MS) {
    return { state: "wait", reason: "booking_overlap", until: new Date(c.lastCampaignRecipientAt.getTime() + NETWORK_BOOKING_OVERLAP_DAYS * DAY_MS) };
  }

  const resets = c.touches.filter(sequenceReset).sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  const latestReset = resets[0] ?? null;
  if (latestReset?.kind === "reply_logged" && latestReset.outcome === "declined") return { state: "stop", reason: "declined" };
  if (latestReset?.kind === "reply_logged" && latestReset.outcome === "asked_to_stop") return { state: "stop", reason: "do_not_contact" };

  const sent = c.touches.flatMap((touch) => {
    if (!isOutboundTouch(touch.kind)) return [];
    const at = touchEffectiveAt(touch);
    if (!at) return [];
    if (latestReset && at.getTime() <= latestReset.occurredAt.getTime()) return [];
    return [{ kind: touch.kind, at }];
  }).sort((a, b) => a.at.getTime() - b.at.getTime());

  if (sent.length >= NETWORK_MAX_UNANSWERED_SENDS) return { state: "stop", reason: "ended_silent" };
  if (sent.length === 1 && sent[0]!.kind === "nudge_drafted") return { state: "stop", reason: "ended_silent" };
  if (sent.length === 0) {
    if (!latestReset) return { state: "starter", reason: "first" };
    return { state: "starter", reason: latestReset.kind === "reply_logged" ? "they_replied" : "reopened" };
  }
  const due = new Date(sent[0]!.at.getTime() + NETWORK_NUDGE_AFTER_DAYS * DAY_MS);
  return now >= due ? { state: "nudge", dueSince: due } : { state: "wait", reason: "too_soon", until: due };
}

const monthDay = (date: Date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Plain words for a list row that cannot draft right now. Null when a draft is offered. */
export function networkNextStepLabel(step: NextStep): string | null {
  if (step.state === "starter" || step.state === "nudge") return null;
  if (step.state === "stop") {
    return {
      suggested: "Suggested. Add it to your network first.",
      archived: "Archived",
      do_not_contact: "Marked do not contact",
      opt_out: "Opted out of booking email",
      ended_silent: "No answer after the nudge. Log a reply, a meeting, or a new reason to start again.",
      declined: "They declined. Log a new reason to start again."
    }[step.reason];
  }
  switch (step.reason) {
    case "no_email": return "Add an email to start";
    case "draft_waiting": return "Draft waiting in Approvals";
    case "mark_sent_first": return "Mark sent first. The last note was executed in Approvals but not confirmed sent.";
    case "weekly_cap": return `Weekly draft limit reached${step.until ? `. Try again ${monthDay(step.until)}` : ""}`;
    case "booking_overlap": return `network_booking_overlap: This inbox already has an open note or a booking pitch in the last ${NETWORK_BOOKING_OVERLAP_DAYS} days.`;
    case "too_soon": return `Too soon to follow up${step.until ? `. Try ${monthDay(step.until)}` : ""}`;
  }
}

// ---------------------------------------------------------------------------
// Discovery helper
// ---------------------------------------------------------------------------

const ACT_SPLIT = /\s+(?:w\/|with|feat\.?|ft\.?)\s+|\s*[,+|]\s*/i;
const ACT_DROP = /tribute|karaoke|open mic|trivia|dj night/i;

/** Act names from a ticketing event title. `&` and `and` are not split: they live in band names. */
export function splitActNames(eventName: string, ownArtistName: string): string[] {
  const own = networkNameKey(ownArtistName);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of eventName.split(ACT_SPLIT)) {
    const name = part.trim();
    if (name.length < 2 || name.length > 80 || ACT_DROP.test(name)) continue;
    const key = networkNameKey(name);
    if (key === own || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Conversation starters (deterministic; facts only from records)
// ---------------------------------------------------------------------------

export type StarterContext = {
  signerName: string | null;
  artistName: string;
  theirName: string;
  firstName: string | null;
  kind: NetworkKind;
  ask: NetworkAskValue;
  sceneRole?: string | null;
  city: string | null;
  /** relation=played and a lastSeenOn date. Never a room we only heard about. */
  playedVenue: { name: string; lastSeenOn: string } | null;
  /** A same-band connection. A free-text introducedByNote is never passed here. */
  introducerName: string | null;
  /** Open we_owe ledger line for this connection. */
  openWeOwe: { what: string } | null;
  /** Confirmed upcoming show at a venue this connection is linked to. */
  linkedShow: { dayLabel: string; venueName: string; city: string } | null;
};

export type NetworkDraft = { subject: string; body: string; evidence: string[] };

const PERSONAL_KINDS = new Set(["band", "venue_staff", "scene"]);
const PERSONAL_ASKS = new Set(["hello", "intro", "co_bill", "show_trade", "opener"]);

/** Personal hellos and intros skip the unsubscribe footer. Promoter and commercial asks keep it. */
export function networkDraftNeedsComplianceFooter(kind: string, ask: string) {
  return !(PERSONAL_KINDS.has(kind) && PERSONAL_ASKS.has(ask));
}

const SLOT_ASKS = new Set<NetworkAskValue>(["co_bill", "opener", "show_trade"]);

function slotEvidence(ctx: StarterContext) {
  return Boolean(ctx.openWeOwe || ctx.linkedShow);
}

/** "a punk and garage band" from up to two genres. Null when there are none. */
export function networkGenreLine(genres: readonly string[]): string | null {
  const picked = genres.map((genre) => genre.trim()).filter(Boolean).slice(0, 2);
  if (!picked.length) return null;
  return `a ${picked.join(" and ")} band`;
}

const greetFor = (ctx: Pick<StarterContext, "firstName">) => ctx.firstName ? `Hey ${ctx.firstName},` : "Hey,";

function subjectLine(ctx: StarterContext): string {
  const { artistName: us, theirName: them, kind, ask } = ctx;
  if (kind === "band" && ask === "co_bill") return `${them} and ${us}`;
  if (kind === "band" && ask === "show_trade") return `Trading shows with ${them}`;
  if (kind === "band" && ask === "opener") return `${them}, a slot question`;
  if (kind === "band") return `${us} here`;
  if (kind === "promoter") return `${us}, a question`;
  if (kind === "scene" && ask === "feature") return `${them} and ${us}`;
  if (kind === "venue_staff") return `${us}, saying hi`;
  return `Hello from ${us}`;
}

function askSentence(ctx: StarterContext, offerSlot: boolean): string {
  const { ask, kind } = ctx;
  const show = ctx.linkedShow;
  const owed = ctx.openWeOwe;
  if (kind === "promoter") {
    return "No date ask. I'm just curious what you look for in a local band and how you like people to get in touch.";
  }
  if (SLOT_ASKS.has(ask)) {
    if (offerSlot && show && ask === "opener") {
      return `We've got a show at ${show.venueName} on ${show.dayLabel}, want to open it?`;
    }
    if (offerSlot && show && ask === "co_bill") {
      return `We've got a show at ${show.venueName} on ${show.dayLabel}, want to hop on it?`;
    }
    if (offerSlot && owed) {
      return `I still owe you ${owed.what}, want to cash it in on one of our shows?`;
    }
    if (offerSlot && show && ask === "show_trade") {
      return `We've got a show at ${show.venueName} on ${show.dayLabel}, want to hop on it? We'd take one of yours down the road.`;
    }
    if (ask === "co_bill") return "Would you be into sharing a bill sometime?";
    if (ask === "opener") return "Would you be into opening a show for us sometime?";
    return "Would you be into swapping shows sometime?";
  }
  if (kind === "scene" && ask === "feature") {
    if (ctx.sceneRole === "photographer") return "If you shoot shows, come to one of ours and I'll put you on the list.";
    if (ctx.sceneRole === "fb_group") return "If the group shares local shows, I'll send you a date when we've got one.";
    return "If you ever feature local bands, I can send you one of our songs.";
  }
  if (kind === "venue_staff") return "Figured I'd say hi to the people running rooms around here.";
  if (kind === "scene") return "Figured I'd say hi since we're both around the local scene.";
  return "Always good to meet another band out here. Would be cool to cross paths at a show sometime.";
}

/** A kind × ask the templates cover. Others fall back to hello. */
export function resolveNetworkAsk(kind: NetworkKind, ask: NetworkAskValue | undefined): NetworkAskValue {
  if (ask && NETWORK_ASKS_BY_KIND[kind].includes(ask)) return ask;
  return defaultNetworkAsk(kind);
}

export function conversationStarterDraft(input: StarterContext): NetworkDraft {
  const ctx = { ...input, ask: resolveNetworkAsk(input.kind, input.ask) };
  const evidence: string[] = [];
  const facts: string[] = [];
  if (ctx.playedVenue) {
    facts.push(`I saw you at ${ctx.playedVenue.name} on ${ctx.playedVenue.lastSeenOn}.`);
    evidence.push(`Played ${ctx.playedVenue.name} on ${ctx.playedVenue.lastSeenOn}`);
  }
  if (ctx.introducerName) {
    facts.push(`${ctx.introducerName} said I should say hi.`);
    evidence.push(`Introducer ${ctx.introducerName}`);
  }
  const offerSlot = SLOT_ASKS.has(ctx.ask) && slotEvidence(ctx);
  if (offerSlot && ctx.linkedShow) evidence.push(`Upcoming show at ${ctx.linkedShow.venueName} on ${ctx.linkedShow.dayLabel}`);
  if (offerSlot && ctx.openWeOwe) evidence.push(`Open we owe: ${ctx.openWeOwe.what}`);
  const self = ctx.signerName ? `I'm ${ctx.signerName} with ${ctx.artistName}.` : `I'm with ${ctx.artistName}.`;
  const intro = [...facts, self, askSentence(ctx, offerSlot)].join(" ");
  const signature = ctx.signerName ?? ctx.artistName;
  const note = wordCount([greetFor(ctx), intro, signature].join(" ")) < 20
    ? intro + " I'm curious what you've got coming up this year."
    : intro;
  const body = [greetFor(ctx), note, signature].join("\n\n");
  return { subject: subjectLine(ctx), body, evidence };
}

export type NudgeContext = Pick<StarterContext, "signerName" | "artistName" | "theirName" | "firstName" | "kind"> & { starterSubject: string };

export function networkNudgeDraft(ctx: NudgeContext): NetworkDraft {
  const stripped = ctx.starterSubject.replace(/^re:\s*/i, "").trim();
  const line = ctx.kind === "band"
    ? "I figured I'd float my last message back up in case it got buried. No worries either way."
    : `${ctx.signerName ? ctx.signerName + " from " : ""}${ctx.artistName} again. I'm floating my last message back up in case it got buried. No worries if the timing's off.`;
  return {
    subject: stripped || `Note from ${ctx.artistName}`,
    body: [greetFor(ctx), line, ctx.signerName ?? ctx.artistName].join("\n\n"),
    evidence: []
  };
}

const VOICE_BANS: readonly RegExp[] = [
  /\bi hope\b/i,
  /\breach(?:ing)? out\b/i,
  /\btouch(?:ing)? base\b/i,
  /\bsynergy\b/i,
  /\bopportunit(?:y|ies)\b/i,
  /\bexcited to\b/i,
  /\blooking forward\b/i,
  /\bcircle back\b/i,
  /\bdon'?t hesitate\b/i,
  /\bdo not hesitate\b/i,
  /\bbest regards\b/i,
  /\bkind regards\b/i,
  /\bto whom it may concern\b/i,
  /\bleverage\b/i,
  /\bjust following up\b/i,
  /\bper my last\b/i,
  // Talk about the message itself, or a disclaimer
  /\bthis (?:short )?(?:note|message|email)\b/i,
  /\bshort note\b/i,
  /\bno favou?r\b/i,
  /\bi don'?t have\b/i,
  /\bplain\b/i,
  /\bi'?m not (?:offering|asking)\b/i,
  /\bsay so and\b/i,
  /\bi can offer\b/i,
  /\bif you want it\b/i,
  /\bbumping\b/i,
  // Robotic stock phrases
  /\bi wanted to\b/i,
  /\bi(?:'m| am) writing\b/i,
  /\bfeel free\b/i,
  /\blet me know\b/i,
  /\bhappy to\b/i,
  /\b(?:love|like) to connect\b/i,
  /\bpick your brain\b/i,
  /\bat your convenience\b/i
];

function voiceBody(body: string) {
  return body.split(/\n\nReply 'unsubscribe'/)[0]?.trim() ?? body.trim();
}

function wordCount(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Flags generic or AI-sounding copy. Empty when the draft can be queued. */
export function networkDraftVoiceProblems(draft: Pick<NetworkDraft, "subject" | "body">, role: "starter" | "nudge", signature: string): string[] {
  const problems: string[] = [];
  const text = `${draft.subject}\n${voiceBody(draft.body)}`;
  for (const pattern of VOICE_BANS) {
    const match = pattern.exec(text);
    if (match) problems.push(match[0]);
  }
  if (/[—–]/.test(text)) problems.push("em dash");
  if (/\p{Extended_Pictographic}/u.test(text)) problems.push("emoji");
  const bangs = text.match(/!/g)?.length ?? 0;
  if (bangs > 1) problems.push("exclamation");
  const body = voiceBody(draft.body);
  if (!/\bI(?:'m|'d|'ll|'ve|’m|’d|’ll|’ve)?\b/.test(body)) problems.push("missing first person");
  const lines = body.split(/\n/).map((line) => line.trim()).filter(Boolean);
  const last = lines[lines.length - 1] ?? "";
  if (!signature || last !== signature || draft.body.trim().split("\n").at(-1)?.trim() !== signature) problems.push("signature");
  if (lines.some((line) => /^(thanks|thank you|best|cheers|sincerely|regards|warmly|yours truly)\b/i.test(line))) problems.push("signature block");
  const words = wordCount(body);
  if (role === "nudge") {
    if (words < 12 || words > 45) problems.push("length");
  } else if (words < 20 || words > 70) problems.push("length");
  return problems;
}

/** Empty when the draft is clean enough to queue. */
export function networkDraftProblems(draft: NetworkDraft, role: "starter" | "nudge", signature: string): string[] {
  return [
    ...bookingCopyLintViolations(draft.subject),
    ...bookingCopyLintViolations(draft.body),
    ...networkDraftVoiceProblems(draft, role, signature)
  ];
}

// ---------------------------------------------------------------------------
// Evidence check for operator-edited drafts
// ---------------------------------------------------------------------------

export type NetworkClaimContext = Pick<StarterContext, "introducerName" | "playedVenue" | "openWeOwe" | "linkedShow">;

/** Words that start a sentence like "<word> said" without naming an introducer. */
const NOT_A_NAME = new Set(["i", "you", "he", "she", "they", "we", "it", "that", "this", "who", "which", "what", "and", "but", "so", "then"]);
const INTRODUCER_CLAIM = /\b([A-Z][\w'’-]*(?:[ ]+[A-Z][\w'’-]*){0,2})[ ]+(?:said|suggested|told me|told us|recommended|mentioned|sent me|put me onto)\b/g;
const SLOT_CLAIM = /\bslots?\b|we['’]ve got a show at|we have a show at|\bopen a show\b|\bhop on\b/gi;
const NAMED_OFFER = /\b(?:shows?|slots?|bill|gig|hop\s+on(?:\s+(?:it|with\s+us))?|open(?:ing)?\s+for\s+us)\s+at\b/gi;
const VENUE_CLAIM = /\b(?:saw (?:you|y['’]all)(?:\s+(?:guys|all|play(?:ing)?))?\s+(?:at|in)|(?:you|you guys|y['’]all|they)\s+played\s+(?:at|in))\b/gi;

// Match the room directly after this claim. A later mention or a longer room
// name with the same prefix cannot supply evidence for this one.
function matchesClaimedRoom(after: string, room: string): boolean {
  const normalize = (value: string) => value.normalize("NFC").replace(/[‘’]/g, "'").replace(/[ \t]+/g, " ").trim().toLowerCase();
  const expected = normalize(room);
  const actual = normalize(after.split("\n", 1)[0] ?? "");
  if (!expected || !actual.startsWith(expected)) return false;
  return /^(?:$|[.,!?;:\n)]| (?:on|in|this|last|next|tonight|tomorrow|yesterday|with|for)\b)/.test(actual.slice(expected.length));
}

/** A stock subject asks a question. It does not offer a slot. */
const SLOT_QUESTION_SUBJECT = /a slot question/gi;

/**
 * Claims in the written words that the record has to back: who introduced us,
 * a slot or show we are offering, and a room we say we saw them at. Template
 * drafts only state claims they have evidence for. A person's edit can add any
 * of them, so the same facts are checked against the text. Empty when clean.
 */
export function networkDraftClaimProblems(draft: Pick<NetworkDraft, "subject" | "body">, context: NetworkClaimContext): string[] {
  const problems: string[] = [];
  const subject = draft.subject.replace(SLOT_QUESTION_SUBJECT, "");
  const text = `${subject}\n${voiceBody(draft.body)}`;

  for (const match of text.matchAll(INTRODUCER_CLAIM)) {
    const name = match[1]!.trim();
    const first = name.split(/\s+/)[0]!.toLowerCase();
    if (NOT_A_NAME.has(first)) continue;
    const known = context.introducerName ? networkNameKey(context.introducerName) : null;
    if (!known) {
      problems.push(`names an introducer ("${match[0].trim()}") but no introducer is on record`);
    } else if (!networkNameKey(name).includes(known) && !known.includes(networkNameKey(name))) {
      problems.push(`names "${name}" as the introducer but the record says ${context.introducerName}`);
    }
  }

  if (!context.linkedShow && !context.openWeOwe) {
    for (const match of text.matchAll(SLOT_CLAIM)) problems.push(`offers a slot or show ("${match[0].trim()}") with no confirmed show or open slot on record`);
  }

  for (const match of text.matchAll(NAMED_OFFER)) {
    const room = context.linkedShow?.venueName;
    if (!room) {
      problems.push("names a venue for an offer with no confirmed show on record");
    } else if (!matchesClaimedRoom(text.slice(match.index + match[0].length), room)) {
      problems.push(`names a room other than ${room} for the upcoming show`);
    }
  }

  for (const match of text.matchAll(VENUE_CLAIM)) {
    const venue = context.playedVenue?.name;
    const after = text.slice(match.index + match[0].length);
    if (!venue) {
      problems.push(`says they played a room ("${match[0].trim()}") but no shared room is on record`);
    } else if (!matchesClaimedRoom(after, venue)) {
      problems.push(`names a room other than ${context.playedVenue!.name} for where they played`);
    }
  }
  return [...new Set(problems)];
}

export type NetworkingExecuteCode =
  | "archived" | "suggested" | "do_not_contact" | "opt_out" | "recipient_changed" | "stale_draft"
  | "cooldown" | "weekly_cap" | "booking_overlap" | "ended_silent" | "declined" | "draft_waiting" | "mark_sent_first";

const EXECUTE_MESSAGES: Record<NetworkingExecuteCode, string> = {
  archived: "This connection is archived. Nothing was sent.",
  suggested: "This connection is still a suggestion. Nothing was sent.",
  do_not_contact: "This connection is marked do not contact. Nothing was sent.",
  opt_out: "This inbox opted out of booking email. Nothing was sent.",
  recipient_changed: "The contact email no longer matches this draft. Nothing was sent.",
  stale_draft: "A reply or meeting was logged after this draft. Nothing was sent.",
  cooldown: "It's too soon to send this note. Nothing was sent.",
  weekly_cap: "The weekly draft limit is full. Nothing was sent.",
  booking_overlap: `network_booking_overlap: This inbox already has an open note or a booking pitch in the last ${NETWORK_BOOKING_OVERLAP_DAYS} days. Nothing was sent.`,
  ended_silent: "This sequence ended after no answer. Nothing was sent.",
  declined: "They declined. Nothing was sent.",
  draft_waiting: "Another draft is still open. Nothing was sent.",
  mark_sent_first: "An earlier note was executed but never marked sent. Mark it sent first. Nothing was sent."
};

export type NetworkingExecuteGuardInput = {
  status: "suggested" | "active" | "archived";
  doNotContact: boolean;
  linkedVenueDoNotContact: boolean;
  contactEmail: string | null;
  recipientEmail: string;
  optOuts: readonly BookingOptOut[];
  touches: readonly NetworkTouchInput[];
  approvalTouchId: string;
  draftAt: Date;
  recentDraftTimes: readonly Date[];
  lastCampaignRecipientAt: Date | null;
  openOutreachToMailbox: boolean;
  now: Date;
};

/** Re-check a networking draft at approval execute time. Pure. */
export function networkingExecuteGuard(input: NetworkingExecuteGuardInput): { ok: true } | { ok: false; code: NetworkingExecuteCode; message: string } {
  const refuse = (code: NetworkingExecuteCode) => ({ ok: false as const, code, message: EXECUTE_MESSAGES[code] });
  if (input.status === "archived") return refuse("archived");
  if (input.status === "suggested") return refuse("suggested");
  if (input.doNotContact || input.linkedVenueDoNotContact) return refuse("do_not_contact");
  if (!input.contactEmail || normalizeMailbox(input.contactEmail) !== normalizeMailbox(input.recipientEmail)) return refuse("recipient_changed");
  if (isBookingOptedOut(input.recipientEmail, input.optOuts) || isBookingOptedOut(input.contactEmail, input.optOuts)) return refuse("opt_out");
  // occurredAt is noon UTC on the day the person entered, so a reply logged the
  // same day as the draft can sort before it. Use the later of when it was
  // logged and the day it happened.
  const stale = input.touches.some((touch) =>
    touch.id !== input.approvalTouchId &&
    (touch.kind === "reply_logged" || touch.kind === "met_in_person" || touch.kind === "played_together" || touch.reopensSequence) &&
    Math.max(touch.createdAt?.getTime() ?? 0, touch.occurredAt.getTime()) > input.draftAt.getTime()
  );
  if (stale) return refuse("stale_draft");
  const windowStart = input.now.getTime() - 7 * DAY_MS;
  const recent = input.recentDraftTimes.filter((at) => at.getTime() > windowStart);
  if (recent.length >= NETWORK_WEEKLY_DRAFT_CAP) return refuse("weekly_cap");
  if (input.openOutreachToMailbox) return refuse("booking_overlap");
  if (input.lastCampaignRecipientAt && input.now.getTime() - input.lastCampaignRecipientAt.getTime() < NETWORK_BOOKING_OVERLAP_DAYS * DAY_MS) {
    return refuse("booking_overlap");
  }
  const touches = input.touches.map((touch) => touch.id === input.approvalTouchId
    ? { ...touch, approvalStatus: null, sentAt: null }
    : touch);
  const step = networkingNextStep({
    status: input.status,
    doNotContact: input.doNotContact,
    linkedVenueDoNotContact: input.linkedVenueDoNotContact,
    email: input.contactEmail,
    optOuts: input.optOuts,
    touches,
    recentDraftTimes: input.recentDraftTimes,
    lastCampaignRecipientAt: input.lastCampaignRecipientAt,
    openOutreachToMailbox: false
  }, input.now);
  if (step.state === "wait" && step.reason === "mark_sent_first") return refuse("mark_sent_first");
  if (step.state === "wait" && step.reason === "draft_waiting") return refuse("draft_waiting");
  if (step.state === "wait" && step.reason === "too_soon") return refuse("cooldown");
  if (step.state === "wait" && step.reason === "weekly_cap") return refuse("weekly_cap");
  if (step.state === "wait" && step.reason === "booking_overlap") return refuse("booking_overlap");
  if (step.state === "stop" && step.reason === "ended_silent") return refuse("ended_silent");
  if (step.state === "stop" && step.reason === "declined") return refuse("declined");
  if (step.state === "stop" && (step.reason === "do_not_contact" || step.reason === "opt_out" || step.reason === "archived")) return refuse(step.reason);
  // Fail closed: only a due starter or nudge may pass. Any other state the
  // branches above did not name still refuses.
  if (step.state === "starter" || step.state === "nudge") return { ok: true };
  return refuse(step.state === "stop" ? "do_not_contact" : "draft_waiting");
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

const kind = z.enum(NETWORK_KINDS);
const ask = z.enum(NETWORK_ASKS);
const sceneRole = z.enum(NETWORK_SCENE_ROLES);
const venueLinks = z.array(z.object({ venueId: z.string().min(1), relation: z.enum(NETWORK_VENUE_RELATIONS) }).strict()).max(20);
const newContact = z.object({ fullName: z.string().trim().min(1).max(120), email: z.email().max(254) }).strict();
const genres = z.array(z.string().trim().toLowerCase().min(1).max(40)).max(8);

export const networkConnectionCreateSchema = z.object({
  kind,
  name: z.string().trim().min(1).max(120),
  sceneRole: sceneRole.optional(),
  contactId: z.string().trim().min(1).optional(),
  contact: newContact.optional(),
  homeCity: z.string().trim().max(120).optional(),
  genres: genres.optional(),
  reach: z.number().int().min(0).max(100_000_000).optional(),
  link: z.url({ protocol: /^https$/ }).max(500).optional(),
  introducedById: z.string().trim().min(1).optional(),
  introducedByNote: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(1000).optional(),
  venues: venueLinks.optional()
}).strict()
  .refine((value) => !(value.contactId && value.contact), { message: "Pick a contact or add one, not both." })
  .refine((value) => value.kind === "scene" || value.sceneRole === undefined, { message: "Only scene connections have a role." });
export type NetworkConnectionCreateInput = z.infer<typeof networkConnectionCreateSchema>;

export const networkConnectionPatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  sceneRole: sceneRole.nullable().optional(),
  contactId: z.string().trim().min(1).nullable().optional(),
  contact: newContact.optional(),
  homeCity: z.string().trim().max(120).nullable().optional(),
  genres: genres.optional(),
  reach: z.number().int().min(0).max(100_000_000).nullable().optional(),
  link: z.url({ protocol: /^https$/ }).max(500).nullable().optional(),
  introducedById: z.string().trim().min(1).nullable().optional(),
  introducedByNote: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  venues: venueLinks.optional(),
  /** suggested → active is "accept". */
  status: z.enum(["active", "archived"]).optional(),
  doNotContact: z.boolean().optional(),
  doNotContactReason: z.string().trim().max(300).optional()
}).strict()
  .refine((value) => Object.keys(value).length > 0, { message: "Send at least one field to change." })
  .refine((value) => !(value.contactId && value.contact), { message: "Pick a contact or add one, not both." });
export type NetworkConnectionPatchInput = z.infer<typeof networkConnectionPatchSchema>;

export const networkTouchCreateSchema = z.object({
  kind: z.enum(["reply_logged", "met_in_person", "played_together", "note"]),
  occurredOn: z.iso.date(),
  summary: z.string().trim().min(1).max(500),
  /** Only with reply_logged: they asked us to stop. */
  optOut: z.boolean().optional(),
  /** Only with reply_logged. asked_to_stop also opts the mailbox out. */
  outcome: z.enum(NETWORK_REPLY_OUTCOMES).optional(),
  /** Only with note: the summary is a new reason to start the sequence again. */
  reopen: z.boolean().optional()
}).strict()
  .refine((value) => !value.optOut || value.kind === "reply_logged", { message: "Opt-out only applies to a logged reply." })
  .refine((value) => !value.outcome || value.kind === "reply_logged", { message: "Outcome only applies to a logged reply." })
  .refine((value) => !value.reopen || value.kind === "note", { message: "A new reason is a note." })
  .refine((value) => !(value.optOut && value.outcome && value.outcome !== "asked_to_stop"), { message: "Opt-out only pairs with asked_to_stop." });
export type NetworkTouchCreateInput = z.infer<typeof networkTouchCreateSchema>;

export const networkMarkSentSchema = z.object({
  reviewKey: z.string().regex(/^[a-f0-9]{64}$/),
  sentAt: z.iso.datetime({ offset: true }).optional()
}).strict();
export type NetworkMarkSentInput = z.infer<typeof networkMarkSentSchema>;

export const networkLedgerCreateSchema = z.object({
  direction: z.enum(["we_owe", "they_owe"]),
  what: z.string().trim().min(1).max(200),
  openedOn: z.iso.date()
}).strict();
export type NetworkLedgerCreateInput = z.infer<typeof networkLedgerCreateSchema>;

export const networkLedgerSettleSchema = z.object({ settledOn: z.iso.date() }).strict();

export const networkPrepareSchema = z.object({
  // A precondition only. Never use this value to address the draft.
  expectedIdentityKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expectedRecipient: z.email().max(254).optional(),
  ask: ask.optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  body: z.string().trim().min(1).max(20000).optional()
}).strict();
export type NetworkPrepareInput = z.infer<typeof networkPrepareSchema>;

export const networkListQuerySchema = z.object({
  view: z.enum(["leads", "all", "suggested"]).default("leads"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  search: z.string().trim().max(120).optional(),
  after: z.string().trim().min(1).max(128).optional()
}).strict().refine((query) => query.view === "all" || (query.search === undefined && query.after === undefined),
  "Search and paging require the Everyone view.");
export type NetworkListQuery = z.infer<typeof networkListQuerySchema>;
