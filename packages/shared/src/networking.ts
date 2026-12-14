/**
 * Networking intel v1: people worth knowing who are not rooms (bands,
 * promoters, venue staff, scene connectors). Everything here is pure: `now`
 * is passed in and nothing reads or writes. Every message built from this is a
 * draft behind an approval; nothing here sends.
 */
import { z } from "zod";
import { bookingCopyLintViolations } from "./booking-cadence";
import { isBookingOptedOut, type BookingOptOut } from "./booking-agent-policy";

const DAY_MS = 86_400_000;

export const NETWORK_NUDGE_AFTER_DAYS = 10;
export const NETWORK_REST_DAYS = 90;
export const NETWORK_WEEKLY_DRAFT_CAP = 5;
export const NETWORK_MAX_UNANSWERED_STARTERS = 3;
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
  kind: NetworkTouchKindValue;
  occurredAt: Date;
  /** Outbound touches only: the linked approval's status. */
  approvalStatus?: string | null | undefined;
  /** Outbound touches only: when the approval was executed. */
  executedAt?: Date | null | undefined;
  createdAt?: Date | undefined;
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

/** When a touch counts from. Outbound drafts count only once their approval executed. */
export function touchEffectiveAt(touch: NetworkTouchInput): Date | null {
  if (!isOutboundTouch(touch.kind)) return touch.occurredAt;
  if (touch.approvalStatus !== "executed") return null;
  return touch.executedAt ?? touch.occurredAt;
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
  | { state: "starter"; reason: "first" | "they_replied" | "rested" }
  | { state: "nudge"; dueSince: Date }
  | { state: "wait"; reason: "no_email" | "draft_waiting" | "weekly_cap" | "booking_pitch_recent" | "too_soon" | "resting"; until?: Date }
  | { state: "stop"; reason: "suggested" | "archived" | "do_not_contact" | "opt_out" | "no_response_3x" };

export type NextStepInput = {
  status: "suggested" | "active" | "archived";
  doNotContact: boolean;
  /** A linked venue (venue_staff / books) is marked do not contact. */
  linkedVenueDoNotContact: boolean;
  email: string | null;
  optOuts: readonly BookingOptOut[];
  touches: readonly NetworkTouchInput[];
  /** When this band prepared each networking draft (any connection) in the last 7 days. */
  recentDraftTimes: readonly Date[];
  /** Newest booking campaign recipient row created for this connection's Contact. */
  lastCampaignRecipientAt: Date | null;
};

export function networkingNextStep(c: NextStepInput, now: Date): NextStep {
  if (c.status === "suggested") return { state: "stop", reason: "suggested" };
  if (c.status === "archived") return { state: "stop", reason: "archived" };
  if (c.doNotContact || c.linkedVenueDoNotContact) return { state: "stop", reason: "do_not_contact" };
  if (c.email && isBookingOptedOut(c.email, c.optOuts)) return { state: "stop", reason: "opt_out" };
  if (!c.email) return { state: "wait", reason: "no_email" };
  if (c.touches.some((touch) => isOutboundTouch(touch.kind) && approvalBlocksDraft(touch.approvalStatus))) {
    return { state: "wait", reason: "draft_waiting" };
  }
  const windowStart = now.getTime() - 7 * DAY_MS;
  const recent = c.recentDraftTimes.filter((at) => at.getTime() > windowStart).sort((a, b) => a.getTime() - b.getTime());
  if (recent.length >= NETWORK_WEEKLY_DRAFT_CAP) {
    return { state: "wait", reason: "weekly_cap", until: new Date(recent[0]!.getTime() + 7 * DAY_MS) };
  }
  if (c.lastCampaignRecipientAt && now.getTime() - c.lastCampaignRecipientAt.getTime() < NETWORK_BOOKING_OVERLAP_DAYS * DAY_MS) {
    return { state: "wait", reason: "booking_pitch_recent", until: new Date(c.lastCampaignRecipientAt.getTime() + NETWORK_BOOKING_OVERLAP_DAYS * DAY_MS) };
  }

  const sent = c.touches.flatMap((touch) => {
    if (!isOutboundTouch(touch.kind)) return [];
    const at = touchEffectiveAt(touch);
    return at ? [{ kind: touch.kind, at }] : [];
  }).sort((a, b) => a.at.getTime() - b.at.getTime());
  const lastOut = sent[sent.length - 1];
  if (!lastOut) return { state: "starter", reason: "first" };

  const lastInbound = c.touches.filter((touch) => isInboundTouch(touch.kind))
    .reduce<Date | null>((latest, touch) => (!latest || touch.occurredAt > latest ? touch.occurredAt : latest), null);
  if (lastInbound && lastInbound > lastOut.at) return { state: "starter", reason: "they_replied" };

  const startersSinceInbound = sent.filter((row) => row.kind === "starter_drafted" && (!lastInbound || row.at > lastInbound)).length;
  if (startersSinceInbound >= NETWORK_MAX_UNANSWERED_STARTERS) return { state: "stop", reason: "no_response_3x" };

  const lastStarter = [...sent].reverse().find((row) => row.kind === "starter_drafted");
  const nudgeSent = sent.some((row) => row.kind === "nudge_drafted" && (!lastStarter || row.at >= lastStarter.at));
  if (!nudgeSent) {
    const due = new Date(lastOut.at.getTime() + NETWORK_NUDGE_AFTER_DAYS * DAY_MS);
    return now >= due ? { state: "nudge", dueSince: due } : { state: "wait", reason: "too_soon", until: due };
  }
  const restEnds = new Date(lastOut.at.getTime() + NETWORK_REST_DAYS * DAY_MS);
  return now >= restEnds ? { state: "starter", reason: "rested" } : { state: "wait", reason: "resting", until: restEnds };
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
      no_response_3x: "No answer after 3 notes. Consider archiving."
    }[step.reason];
  }
  switch (step.reason) {
    case "no_email": return "Add an email to start";
    case "draft_waiting": return "Draft waiting in Approvals";
    case "weekly_cap": return `Weekly draft limit reached${step.until ? `. Try again ${monthDay(step.until)}` : ""}`;
    case "booking_pitch_recent": return "Got a booking pitch recently. Waiting so we don't double up.";
    case "too_soon": return `Too soon to follow up${step.until ? `. Try ${monthDay(step.until)}` : ""}`;
    case "resting": return `Resting${step.until ? ` until ${monthDay(step.until)}` : ""}`;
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
  artistName: string;
  theirName: string;
  firstName: string | null;
  kind: NetworkKind;
  ask: NetworkAskValue;
  sceneRole?: string | null;
  city: string | null;
  sharedVenue: { name: string; when: "recently" | null } | null;
  ourNextShow: { dayLabel: string; venueName: string; city: string } | null;
  genreLine: string | null;
  linkUrl: string | null;
  introducedByName: string | null;
};

export type NetworkDraft = { subject: string; body: string };

/** "a punk and garage band" from up to two genres. Null when there are none. */
export function networkGenreLine(genres: readonly string[]): string | null {
  const picked = genres.map((genre) => genre.trim()).filter(Boolean).slice(0, 2);
  if (!picked.length) return null;
  return `a ${picked.join(" and ")} band`;
}

const greetFor = (ctx: Pick<StarterContext, "kind" | "firstName" | "theirName">) =>
  ctx.kind === "band" ? `Hey ${ctx.firstName ?? `${ctx.theirName} folks`},` : `Hi ${ctx.firstName ?? "there"},`;

function askLine(ctx: StarterContext): string {
  const { ask, kind, ourNextShow: show } = ctx;
  if (kind === "band" && ask === "co_bill") {
    return "Low-key idea: want to share a bill sometime? We'd push it hard on both sides. No dates in mind yet, just saying hi first.";
  }
  if (kind === "band" && ask === "show_trade") {
    return "Want to trade shows? We'd get you on a bill in our town and you'd do the same in yours. Happy to go first.";
  }
  if (kind === "band" && ask === "opener") {
    return show ? `We're playing ${show.venueName} on ${show.dayLabel}. Want the opening slot?` : "If you ever need an opener, we'd love to.";
  }
  if (kind === "promoter") return "Not pitching a date today. What do you look for in a local band, and how do you like to be approached?";
  if (kind === "scene" && ask === "feature") {
    const base = ctx.sceneRole === "photographer" ? "Would you want to shoot a show? We'll put you on the list."
      : ctx.sceneRole === "fb_group" ? "Mind if we share our shows in the group now and then?"
      : "If you ever feature local bands, we'd love to send a track.";
    return show ? `${base} Next up: ${show.venueName} in ${show.city} on ${show.dayLabel}.` : base;
  }
  if (kind === "scene") return "Big fans of what you do for the scene. Just saying hi.";
  return "No ask, just wanted to put a face to the name. Hope to catch a show soon.";
}

function subjectLine(ctx: StarterContext): string {
  const { artistName: us, theirName: them, city, kind, ask } = ctx;
  if (kind === "band" && ask === "co_bill") return `${us} + ${them}${city ? ` in ${city}` : ""}?`;
  if (kind === "band" && ask === "show_trade") return `Show trade? ${us} / ${them}`;
  if (kind === "band" && ask === "opener") return `Opening slot for ${them}?`;
  if (kind === "promoter") return `${us}, on your radar?`;
  if (kind === "scene" && ask === "feature") return `${us} for ${them}?`;
  return `Hi from ${us}`;
}

/** A kind × ask the templates cover. Others fall back to hello. */
export function resolveNetworkAsk(kind: NetworkKind, ask: NetworkAskValue | undefined): NetworkAskValue {
  if (ask && NETWORK_ASKS_BY_KIND[kind].includes(ask)) return ask;
  return defaultNetworkAsk(kind);
}

export function conversationStarterDraft(input: StarterContext): NetworkDraft {
  const ctx = { ...input, ask: resolveNetworkAsk(input.kind, input.ask) };
  const hook = ctx.introducedByName ? `${ctx.introducedByName} said we should say hi.`
    : ctx.sharedVenue ? `Saw you played ${ctx.sharedVenue.name}${ctx.sharedVenue.when === "recently" ? " recently" : ""}.`
    : `Been hearing good things about ${ctx.theirName}${ctx.city ? ` around ${ctx.city}` : ""}.`;
  const us = `We're ${ctx.artistName}${ctx.genreLine ? `, ${ctx.genreLine}` : ""}.`;
  const parts = [greetFor(ctx), `${hook} ${us}`, askLine(ctx), ctx.linkUrl ?? "", `— ${ctx.artistName}`].filter(Boolean);
  return { subject: subjectLine(ctx), body: parts.join("\n\n") };
}

export type NudgeContext = Pick<StarterContext, "artistName" | "theirName" | "firstName" | "kind"> & { starterSubject: string };

export function networkNudgeDraft(ctx: NudgeContext): NetworkDraft {
  const subject = /^re:/i.test(ctx.starterSubject) ? ctx.starterSubject : `Re: ${ctx.starterSubject}`;
  return {
    subject,
    body: [greetFor(ctx), "Floating this back up in case it got buried. No pressure either way.", `— ${ctx.artistName}`].join("\n\n")
  };
}

/** Empty when the draft is clean. */
export function networkDraftProblems(draft: NetworkDraft): string[] {
  return [...bookingCopyLintViolations(draft.subject), ...bookingCopyLintViolations(draft.body)];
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
  optOut: z.boolean().optional()
}).strict().refine((value) => !value.optOut || value.kind === "reply_logged", { message: "Opt-out only applies to a logged reply." });
export type NetworkTouchCreateInput = z.infer<typeof networkTouchCreateSchema>;

export const networkLedgerCreateSchema = z.object({
  direction: z.enum(["we_owe", "they_owe"]),
  what: z.string().trim().min(1).max(200),
  openedOn: z.iso.date()
}).strict();
export type NetworkLedgerCreateInput = z.infer<typeof networkLedgerCreateSchema>;

export const networkLedgerSettleSchema = z.object({ settledOn: z.iso.date() }).strict();

export const networkPrepareSchema = z.object({
  ask: ask.optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  body: z.string().trim().min(1).max(20000).optional()
}).strict();
export type NetworkPrepareInput = z.infer<typeof networkPrepareSchema>;

export const networkListQuerySchema = z.object({
  view: z.enum(["leads", "all", "suggested"]).default("leads"),
  limit: z.coerce.number().int().min(1).max(200).default(50)
}).strict();
export type NetworkListQuery = z.infer<typeof networkListQuerySchema>;
