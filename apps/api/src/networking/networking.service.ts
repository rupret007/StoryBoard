import { cancelCampaignFollowUps } from "../booking/cancel-follow-ups";
import { manualCampaignOverlap } from "./manual-campaign-overlap";
import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  NETWORK_ASK_LABELS,
  NETWORK_ASKS_BY_KIND,
  NETWORK_BOOKING_OVERLAP_DAYS,
  NETWORK_KIND_LABELS,
  NETWORK_WEEKLY_DRAFT_CAP,
  bookingCopyLintViolations,
  bookingOptOutSchema,
  conversationStarterDraft,
  defaultNetworkAsk,
  isOutboundTouch,
  networkDraftCapInstant,
  networkDraftClaimProblems,
  networkDraftNeedsComplianceFooter,
  networkDraftProblems,
  networkNameKey,
  networkNextStepLabel,
  networkNudgeDraft,
  networkSourceKey,
  networkWarmth,
  networkWarmthBand,
  networkingNextStep,
  networkingPriority,
  normalizeMailbox,
  resolveNetworkAsk,
  splitActNames,
  touchEffectiveAt,
  type NetworkAskValue,
  type NetworkConnectionCreateInput,
  type NetworkConnectionPatchInput,
  type NetworkKind,
  type NetworkLedgerCreateInput,
  type NetworkListQuery,
  type NetworkMarkSentInput,
  type NetworkPrepareInput,
  type NetworkTouchCreateInput,
  type NetworkTouchInput,
  type NextStep,
  type StarterContext
} from "@storyboard/shared";
import { Prisma } from "../generated/prisma/client";
import { ApprovalStatus, BookingAgentActionStatus, BookingCampaignDeliveryStatus } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { withComplianceHooks } from "../booking-agent/outbound-compliance";
import { assertNotOptedOut, assertVenuesContactable } from "../booking/venue-do-not-contact";
import { PrismaService } from "../prisma/prisma.service";
import { loadNetworkIdentity } from "./network-identity";
import { crossBandOutreach } from "./cross-band-outreach";
import { networkDraftEnvelope } from "./networking-execute-guard";

const DAY_MS = 86_400_000;
const LIST_CAP = 200;
const MARK_SENT_CLOCK_TOLERANCE_MS = 2 * 60_000;
/** Open booking stages from target through hold, including a "try later" nurture. */
const OPEN_STAGES = ["target", "outreach", "conversation", "nurture", "offer", "hold"] as const;

type Tx = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };
type VenueLink = {
  venueId: string;
  relation: string;
  lastSeenOn: Date | null;
  venue: { id: string; artistId: string; name: string; city: string; doNotContact: boolean; relationshipTier: string | null } | null;
};
type ConnectionRow = {
  id: string;
  artistId: string;
  kind: NetworkKind;
  status: "suggested" | "active" | "archived";
  name: string;
  nameKey: string;
  sceneRole: string | null;
  contactId: string | null;
  homeCity: string | null;
  genres: string[];
  reach: number | null;
  link: string | null;
  introducedById: string | null;
  introducedByNote: string | null;
  notes: string | null;
  sourceMetadata: Prisma.JsonValue | null;
  doNotContact: boolean;
  doNotContactReason: string | null;
  updatedAt: Date;
  contact: { id: string; fullName: string; email: string | null; artistId: string } | null;
  venues: VenueLink[];
  introducedBy: { id: string; name: string; artistId: string } | null;
  introduced: { id: string; name: string; kind: string }[];
};
type TouchRow = {
  id: string;
  connectionId: string;
  kind: NetworkTouchInput["kind"];
  ask: string | null;
  occurredAt: Date;
  summary: string;
  approvalRequestId: string | null;
  sentAt: Date | null;
  sentTo: string | null;
  outcome: NetworkTouchInput["outcome"];
  reopensSequence: boolean;
  createdAt: Date;
  approvalRequest: { id: string; status: string; executionAttemptedAt: Date | null } | null;
};
type LedgerRow = {
  id: string;
  connectionId: string;
  direction: "we_owe" | "they_owe";
  what: string;
  openedOn: Date;
  settledOn: Date | null;
};

const confirmationSelect = {
  connection: { select: { contact: { select: { artistId: true, email: true } } } },
  id: true, connectionId: true, kind: true, sentAt: true, createdAt: true,
  approvalRequest: { select: {
    id: true, artistId: true, sourceKey: true, actionType: true, status: true,
    executionAttemptedAt: true, updatedAt: true, payload: true
  } }
} as const;

function confirmedEnvelope(artistId: string, touch: Prisma.NetworkTouchGetPayload<{ select: typeof confirmationSelect }>) {
  const approval = touch.approvalRequest;
  if (!isOutboundTouch(touch.kind) || approval?.status !== "executed") {
    throw new ConflictException("Execute the draft in Approvals before marking it sent.");
  }
  const envelope = networkDraftEnvelope(approval, touch.connectionId, touch.id);
  if (!approval.executionAttemptedAt || approval.artistId !== artistId || !envelope) {
    throw new ConflictException("The executed approval does not match this networking draft. Nothing was marked sent.");
  }
  const contact = touch.connection.contact;
  const currentEmail = contact?.artistId === artistId ? contact.email?.trim() || null : null;
  const reviewKey = createHash("sha256").update(JSON.stringify([
    artistId, touch.id, touch.connectionId, approval.id, approval.updatedAt, approval.executionAttemptedAt,
    envelope.recipient, envelope.subject, currentEmail
  ])).digest("hex");
  return { ...envelope, currentEmail, reviewKey };
}

const connectionSelect = {
  id: true, artistId: true, kind: true, status: true, name: true, nameKey: true, sceneRole: true,
  contactId: true, homeCity: true, genres: true, reach: true, link: true, introducedById: true,
  introducedByNote: true, notes: true, sourceMetadata: true, doNotContact: true, doNotContactReason: true, updatedAt: true,
  contact: { select: { id: true, fullName: true, email: true, artistId: true } },
  venues: { select: { venueId: true, relation: true, lastSeenOn: true, venue: { select: { id: true, artistId: true, name: true, city: true, doNotContact: true, relationshipTier: true } } } },
  introducedBy: { select: { id: true, name: true, artistId: true } },
  introduced: { select: { id: true, name: true, kind: true } }
} satisfies Prisma.NetworkConnectionSelect;

const duplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const noon = (day: string) => new Date(`${day}T12:00:00.000Z`);
const dayStamp = (dates: readonly string[]) => {
  const latest = dates.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort().at(-1);
  return latest ? new Date(`${latest}T00:00:00.000Z`) : null;
};
const monthDay = (day: string) => new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function asTouch(row: TouchRow): NetworkTouchInput {
  return {
    id: row.id,
    kind: row.kind,
    occurredAt: row.occurredAt,
    approvalStatus: row.approvalRequest?.status ?? null,
    executedAt: row.approvalRequest?.executionAttemptedAt ?? null,
    sentAt: row.sentAt,
    createdAt: row.createdAt,
    outcome: row.outcome,
    reopensSequence: row.reopensSequence
  };
}

const OPEN_OUTREACH = [ApprovalStatus.proposed, ApprovalStatus.pending, ApprovalStatus.approved] as const;
const COUNTED_PITCH_APPROVALS = [ApprovalStatus.pending, ApprovalStatus.approved, ApprovalStatus.executed] as const;
const RECENT_DELIVERY = [BookingCampaignDeliveryStatus.drafted, BookingCampaignDeliveryStatus.sent, BookingCampaignDeliveryStatus.sending, BookingCampaignDeliveryStatus.unknown] as const;
const RECENT_PITCH = [BookingAgentActionStatus.drafted, BookingAgentActionStatus.sent, BookingAgentActionStatus.approval_requested] as const;

function payloadEmails(payload: unknown) {
  const drafts = asObject(payload).drafts;
  if (!Array.isArray(drafts)) return [];
  return drafts.flatMap((draft) => {
    const to = asObject(asObject(draft).message).to;
    return typeof to === "string" && to.trim() ? [to.trim()] : [];
  });
}

const dayLabel = (date: Date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** A room we would be writing because this person works or books there, not merely played it. */
function staffedVenueIds(connection: ConnectionRow) {
  return connection.venues.flatMap((link) => {
    if (!link.venue || link.venue.artistId !== connection.artistId) return [];
    if (connection.kind === "venue_staff" || link.relation === "books" || link.relation === "works") return [link.venueId];
    return [];
  });
}

function evidenceLines(metadata: unknown) {
  const venues = asObject(metadata).venues;
  if (!Array.isArray(venues)) return [];
  const lines: string[] = [];
  for (const item of venues) {
    const row = asObject(item);
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name) continue;
    const dates = Array.isArray(row.dates) ? row.dates.filter((date): date is string => typeof date === "string") : [];
    const latest = dates.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort().at(-1);
    lines.push(latest ? `On a bill at ${name} (${monthDay(latest)})` : `On a bill at ${name}`);
    if (lines.length === 3) break;
  }
  return lines;
}

function serializeStep(step: NextStep) {
  if (step.state === "nudge") return { state: step.state, dueSince: step.dueSince.toISOString() };
  if (step.state === "wait" && step.until) return { state: step.state, reason: step.reason, until: step.until.toISOString() };
  return step;
}

/**
 * People worth knowing who are not rooms. Listing is read-only. The only
 * outbound path is one pending Gmail-draft approval; nothing is sent here.
 */
@Injectable()
export class NetworkingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
    private readonly config: ConfigService
  ) {}

  private compliance() {
    return {
      mailto: this.config.get<string>("BOOKING_UNSUBSCRIBE_MAILTO"),
      url: this.config.get<string>("BOOKING_UNSUBSCRIBE_URL"),
      postalAddress: this.config.get<string>("BOOKING_POSTAL_ADDRESS")
    };
  }

  private async load(db: Tx, artistId: string, now: Date, scope?: string | NetworkListQuery) {
    const since7 = new Date(now.getTime() - 7 * DAY_MS);
    const showEnd = new Date(now.getTime() + 120 * DAY_MS);
    const directory = typeof scope === "object" && scope.view === "all" ? scope : undefined;
    const where: Prisma.NetworkConnectionWhereInput = { artistId };
    if (typeof scope === "string") where.id = scope;
    if (directory) {
      where.status = { not: "suggested" };
      if (directory.search) {
        // Treat SQL LIKE wildcards in band names as literal characters.
        const match = { contains: directory.search.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
        where.OR = [{ name: match }, { homeCity: match }];
      }
      if (directory.after) {
        const anchor = await db.networkConnection.findFirst({
          where: { ...where, id: directory.after }, select: { createdAt: true, id: true }
        });
        if (!anchor) throw new BadRequestException("This page changed. Search again to refresh the list.");
        where.AND = [{ OR: [
          { createdAt: { lt: anchor.createdAt } },
          { createdAt: anchor.createdAt, id: { gt: anchor.id } }
        ] }];
      }
    }
    const connections = await db.networkConnection.findMany({
      where, select: connectionSelect,
      orderBy: [directory ? { createdAt: "desc" } : { updatedAt: "desc" }, { id: "asc" }],
      take: directory ? directory.limit + 1 : typeof scope === "string" ? 1 : LIST_CAP
    }) as ConnectionRow[];
    const touches = await db.networkTouch.findMany({
      where: { artistId },
      select: {
        id: true, connectionId: true, kind: true, ask: true, occurredAt: true, summary: true,
        approvalRequestId: true, sentAt: true, sentTo: true, outcome: true, reopensSequence: true, createdAt: true,
        approvalRequest: { select: { id: true, status: true, executionAttemptedAt: true } }
      },
      orderBy: [{ occurredAt: "desc" }, { id: "asc" }]
    }) as TouchRow[];
    const ledger = await db.networkLedgerEntry.findMany({
      where: { artistId },
      select: { id: true, connectionId: true, direction: true, what: true, openedOn: true, settledOn: true },
      orderBy: [{ openedOn: "desc" }, { id: "asc" }]
    }) as LedgerRow[];
    const sprints = await db.bookingMarketSprint.findMany({ where: { artistId, status: "active" }, select: { city: true } });
    const opportunities = await db.bookingOpportunity.findMany({
      where: { artistId, stage: { in: [...OPEN_STAGES] }, venueId: { not: null } },
      select: { venueId: true }
    });
    const optOuts = await db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } });
    const identity = await loadNetworkIdentity(db, artistId);
    const profile = await db.artistBookingProfile.findUnique({ where: { artistId }, select: { genres: true } });
    const shows = await db.bandEvent.findMany({
      where: { artistId, status: "confirmed", startsAt: { gte: now, lte: showEnd } },
      select: { startsAt: true, venueId: true, venue: { select: { id: true, name: true, city: true } } },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    });
    const openApprovals = await db.approvalRequest.findMany({
      where: { artistId, actionType: { in: ["outbound_email_batch", "outbound_email_send_batch"] }, status: { in: [...OPEN_OUTREACH] } },
      select: { id: true, payload: true, status: true }
    });
    const deliveries = await db.bookingCampaignDelivery.findMany({
      where: { artistId, status: { in: [...RECENT_DELIVERY] } },
      select: {
        status: true, sentAt: true, attemptedAt: true,
        approval: { select: { status: true, payload: true } },
        recipient: { select: { contact: { select: { email: true, artistId: true } } } }
      }
    });
    const manualReports = await db.bookingCampaignRecipient.findMany({
      where: { manualSendReportedAt: { gte: new Date(now.getTime() - NETWORK_BOOKING_OVERLAP_DAYS * DAY_MS) }, campaign: { artistId }, prospect: { artistId } },
      select: {
        id: true, campaignId: true, manualSendReportedAt: true,
        contact: { select: { email: true, artistId: true } },
        deliveries: {
          where: { artistId, status: { in: ["drafted", "sent"] }, approval: { artistId, status: "executed", actionType: "outbound_email_batch" } }, orderBy: { createdAt: "asc" },
          select: { approval: { select: { payload: true } } }
        }
      }
    });
    const pitches = await db.bookingAgentAction.findMany({
      where: { artistId, kind: "first_pitch", status: { in: [...RECENT_PITCH] } },
      select: { targetEmail: true, updatedAt: true, status: true }
    });
    return { connections, touches, ledger, sprints, opportunities, optOuts, identity, profile, shows, openApprovals, deliveries, manualReports, pitches, since7, now, artistId };
  }

  private compose(loaded: Awaited<ReturnType<NetworkingService["load"]>>) {
    const { connections, touches, ledger, sprints, opportunities, optOuts, identity, shows, openApprovals, deliveries, manualReports, pitches, since7, now, artistId } = loaded;
    const byConnection = new Map<string, TouchRow[]>();
    for (const touch of touches) {
      const list = byConnection.get(touch.connectionId) ?? [];
      list.push(touch);
      byConnection.set(touch.connectionId, list);
    }
    // An introducer may be on a different page. All touches are band-scoped.
    const warmthOf = new Map(Array.from(byConnection, ([id, rows]) => [id, networkWarmth(rows.map(asTouch), now)] as const));
    const openVenues = new Set(opportunities.flatMap((row) => row.venueId ? [row.venueId] : []));
    const sprintCities = new Set(sprints.map((sprint) => networkNameKey(sprint.city)));
    const isTarget = (link: VenueLink) => {
      const venue = link.venue;
      if (!venue || venue.artistId !== artistId) return false;
      return openVenues.has(venue.id) || venue.relationshipTier === "warm" || venue.relationshipTier === "regular"
        || sprintCities.has(networkNameKey(venue.city));
    };
    const recentDraftTimes = touches.flatMap((touch) => {
      const at = networkDraftCapInstant(asTouch(touch));
      return at && at.getTime() > since7.getTime() ? [at] : [];
    });
    const overlapSince = now.getTime() - NETWORK_BOOKING_OVERLAP_DAYS * DAY_MS;
    const overlap = new Map<string, { openIds: string[]; latest: Date | null }>();
    const noteMailbox = (email: string, openId: string | null, at: Date | null) => {
      const key = normalizeMailbox(email);
      if (!key.includes("@")) return;
      const row = overlap.get(key) ?? { openIds: [], latest: null };
      if (openId) row.openIds.push(openId);
      if (at && at.getTime() > overlapSince && (!row.latest || at > row.latest)) row.latest = at;
      overlap.set(key, row);
    };
    for (const approval of openApprovals) {
      if (!(OPEN_OUTREACH as readonly string[]).includes(approval.status)) continue;
      for (const email of payloadEmails(approval.payload)) noteMailbox(email, approval.id, null);
    }
    for (const report of manualReports) {
      const manual = manualCampaignOverlap(artistId, report, report.deliveries.map((d) => d.approval.payload));
      if (manual) for (const email of manual.emails) noteMailbox(email, null, manual.at);
    }
    for (const delivery of deliveries) {
      const at = delivery.sentAt ?? delivery.attemptedAt ?? null;
      const approvalStatus = delivery.approval?.status ?? "";
      if (!at || !(COUNTED_PITCH_APPROVALS as readonly string[]).includes(approvalStatus)) continue;
      const emails = [
        ...payloadEmails(delivery.approval?.payload),
        ...(delivery.recipient?.contact?.artistId === artistId && delivery.recipient.contact.email ? [delivery.recipient.contact.email] : [])
      ];
      for (const email of emails) noteMailbox(email, null, at);
    }
    for (const pitch of pitches) {
      if (!(RECENT_PITCH as readonly string[]).includes(pitch.status)) continue;
      noteMailbox(pitch.targetEmail, null, pitch.updatedAt);
    }
    const { artistName, signerName, identityKey } = identity;
    const bandGenres = loaded.profile?.genres ?? [];

    const project = (connection: ConnectionRow) => {
      const ownTouches = (byConnection.get(connection.id) ?? []).map(asTouch);
      const counted = ownTouches.some((touch) => touchEffectiveAt(touch));
      const openLedger = ledger.filter((entry) => entry.connectionId === connection.id && !entry.settledOn);
      const openTheyOwe = openLedger.filter((entry) => entry.direction === "they_owe").length;
      const openWeOwe = openLedger.filter((entry) => entry.direction === "we_owe").length;
      const shared = connection.venues.flatMap((link) => {
        if (!link.venue || link.venue.artistId !== artistId) return [];
        return [{ name: link.venue.name, relation: link.relation as "played" | "works" | "books", target: isTarget(link), link }];
      });
      const introducer = connection.introducedBy?.artistId === artistId ? connection.introducedBy : null;
      const scored = networkingPriority({
        kind: connection.kind,
        reach: connection.reach,
        sharedVenues: shared.map(({ name, relation, target }) => ({ name, relation, target })),
        openTheyOwe, openWeOwe, bandGenres, theirGenres: connection.genres, touches: ownTouches,
        introducedById: introducer?.id ?? null,
        introducedByName: introducer?.name ?? null,
        introducerWarmth: introducer ? warmthOf.get(introducer.id) ?? networkWarmth([], now) : null
      }, now);
      const linkedVenueDoNotContact = connection.venues.some((link) => {
        if (!link.venue?.doNotContact || link.venue.artistId !== artistId) return false;
        return connection.kind === "venue_staff" || link.relation === "books" || link.relation === "works";
      });
      const email = connection.contact?.artistId === artistId ? connection.contact.email?.trim() || null : null;
      const ownApprovalIds = new Set((byConnection.get(connection.id) ?? []).flatMap((touch) => touch.approvalRequestId ? [touch.approvalRequestId] : []));
      const mailbox = email ? overlap.get(normalizeMailbox(email)) : undefined;
      const step = networkingNextStep({
        status: connection.status,
        doNotContact: connection.doNotContact,
        linkedVenueDoNotContact,
        email,
        optOuts,
        touches: ownTouches,
        recentDraftTimes,
        lastCampaignRecipientAt: mailbox?.latest ?? null,
        openOutreachToMailbox: mailbox?.openIds.some((id) => !ownApprovalIds.has(id)) ?? false
      }, now);
      const played = connection.venues
        .filter((link) => link.relation === "played" && link.lastSeenOn && link.venue && link.venue.artistId === artistId)
        .sort((a, b) => (b.lastSeenOn?.getTime() ?? 0) - (a.lastSeenOn?.getTime() ?? 0));
      const room = played[0];
      const playedVenue = room?.lastSeenOn && room.venue ? { name: room.venue.name, lastSeenOn: dayLabel(room.lastSeenOn) } : null;
      const owed = openLedger.find((entry) => entry.direction === "we_owe") ?? null;
      const linkedIds = new Set(connection.venues.map((link) => link.venueId));
      const show = shows.find((event) => event.startsAt && event.venueId && linkedIds.has(event.venueId) && event.venue);
      const fullName = connection.contact?.artistId === artistId ? connection.contact.fullName.trim() : "";
      const token = fullName.split(/\s+/)[0] ?? "";
      const firstName = token.length >= 2 && networkNameKey(token) !== networkNameKey(connection.name) && networkNameKey(fullName) !== networkNameKey(connection.name) ? token : null;
      const executedStarter = (byConnection.get(connection.id) ?? [])
        .filter((touch) => touch.kind === "starter_drafted" && touch.sentAt)
        .sort((a, b) => (b.sentAt?.getTime() ?? 0) - (a.sentAt?.getTime() ?? 0))[0];
      const markSent = (byConnection.get(connection.id) ?? []).find((touch) =>
        isOutboundTouch(touch.kind) && touch.approvalRequest?.status === "executed" && !touch.sentAt
      );
      const lastTouch = ownTouches.reduce<Date | null>((latest, touch) => {
        const at = touchEffectiveAt(touch);
        return at && (!latest || at > latest) ? at : latest;
      }, null);
      const draftFacts: StarterContext & { identityKey: string; starterSubject: string | null } = {
        artistName, signerName, identityKey,
        theirName: connection.name,
        firstName,
        kind: connection.kind,
        ask: resolveNetworkAsk(connection.kind, undefined),
        sceneRole: connection.sceneRole,
        city: connection.homeCity,
        playedVenue,
        introducerName: introducer?.name ?? null,
        openWeOwe: owed ? { what: owed.what } : null,
        linkedShow: show?.startsAt && show.venue ? {
          dayLabel: show.startsAt.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }),
          venueName: show.venue.name,
          city: show.venue.city
        } : null,
        starterSubject: executedStarter?.summary ?? null
      };
      return {
        id: connection.id,
        kind: connection.kind,
        name: connection.name,
        status: connection.status,
        sceneRole: connection.sceneRole,
        email,
        homeCity: connection.homeCity,
        genres: connection.genres,
        reach: connection.reach,
        link: connection.link,
        notes: connection.notes,
        doNotContact: connection.doNotContact,
        doNotContactReason: connection.doNotContactReason,
        warmth: scored.warmth,
        warmthBand: networkWarmthBand(scored.warmth, counted),
        priority: scored.priority,
        reasons: scored.reasons,
        nextStep: step,
        openLedger: { weOwe: openWeOwe, theyOwe: openTheyOwe },
        lastTouchAt: lastTouch?.toISOString() ?? null,
        updatedAt: connection.updatedAt.toISOString(),
        sharedVenues: shared.map(({ name, relation, target, link }) => ({
          venueId: link.venueId, name, relation, target, lastSeenOn: link.lastSeenOn?.toISOString().slice(0, 10) ?? null
        })),
        evidence: evidenceLines(connection.sourceMetadata),
        markSentTouchId: markSent?.id ?? null,
        introducedBy: introducer ? { id: introducer.id, name: introducer.name, note: connection.introducedByNote } : null,
        introduced: connection.introduced,
        draftFacts
      };
    };

    const rows = connections.map(project);
    return { rows, recentDraftTimes, byConnection, ledger, project };
  }

  private present(row: ReturnType<ReturnType<NetworkingService["compose"]>["project"]>) {
    const { nextStep, ...rest } = row;
    return { ...rest, nextStep: serializeStep(nextStep) };
  }

  async list(artistId: string, query: NetworkListQuery, now = new Date(), operatorId?: string) {
    const db = this.prisma.client as Tx;
    const composed = this.compose(await this.load(db, artistId, now, query));
    const suggestedCount = query.view === "all"
      ? await db.networkConnection.count({ where: { artistId, status: "suggested" } })
      : composed.rows.filter((row) => row.status === "suggested").length;
    let rows = composed.rows;
    if (query.view !== "all") {
      rows = rows.filter((row) => query.view === "leads"
        ? row.status === "active" && (row.nextStep.state === "starter" || row.nextStep.state === "nudge")
        : row.status === "suggested");
      rows.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
    }
    const visible = rows.slice(0, query.limit);
    const overlaps = await crossBandOutreach(db, artistId, operatorId, visible.flatMap((row) => row.email ? [row.email] : []), now);
    return {
      view: query.view,
      nextCursor: query.view === "all" && rows.length > query.limit ? rows[query.limit - 1]!.id : null,
      weeklyDraftsUsed: composed.recentDraftTimes.length,
      weeklyDraftCap: NETWORK_WEEKLY_DRAFT_CAP,
      suggestedCount,
      rows: visible.map((row) => ({ ...this.present(row), otherOwnedBandOverlap: !!row.email && overlaps.has(normalizeMailbox(row.email)) }))
    };
  }

  async get(artistId: string, id: string, now = new Date(), operatorId?: string) {
    const loaded = await this.load(this.prisma.client as Tx, artistId, now, id);
    const composed = this.compose(loaded);
    const row = composed.rows.find((item) => item.id === id);
    if (!row) throw new NotFoundException("Connection not found.");
    const touches = (composed.byConnection.get(id) ?? []).map((touch) => ({
      id: touch.id, kind: touch.kind, ask: touch.ask, occurredAt: touch.occurredAt.toISOString(),
      summary: touch.summary, approvalStatus: touch.approvalRequest?.status ?? null,
      sentAt: touch.sentAt?.toISOString() ?? null, outcome: touch.outcome ?? null, reopensSequence: touch.reopensSequence
    }));
    const ledger = composed.ledger.filter((entry) => entry.connectionId === id).map((entry) => ({
      id: entry.id, direction: entry.direction, what: entry.what,
      openedOn: entry.openedOn.toISOString().slice(0, 10),
      settledOn: entry.settledOn?.toISOString().slice(0, 10) ?? null
    }));
    const overlaps = await crossBandOutreach(this.prisma.client as Tx, artistId, operatorId, row.email ? [row.email] : [], now);
    return { ...this.present(row), otherOwnedBandOverlap: !!row.email && overlaps.has(normalizeMailbox(row.email)), touches, ledger };
  }

  private async ownedContact(tx: Tx, artistId: string, contactId: string) {
    const contact = await tx.contact.findFirst({ where: { id: contactId, artistId }, select: { id: true } });
    if (!contact) throw new NotFoundException("Contact not found.");
    return contact.id;
  }

  private async ownedVenues(tx: Tx, artistId: string, venues: { venueId: string }[] | undefined) {
    if (!venues?.length) return;
    const ids = [...new Set(venues.map((venue) => venue.venueId))];
    const found = await tx.venue.findMany({ where: { artistId, id: { in: ids } }, select: { id: true } });
    if (found.length !== ids.length) throw new NotFoundException("Venue not found.");
  }

  private async ownedIntroducer(tx: Tx, artistId: string, introducedById: string | null | undefined, selfId: string | null) {
    if (!introducedById) return;
    if (introducedById === selfId) throw new BadRequestException("A connection can't introduce itself.");
    const row = await tx.networkConnection.findFirst({ where: { id: introducedById, artistId }, select: { id: true } });
    if (!row) throw new NotFoundException("Introducer not found.");
  }

  private async writeVenues(tx: Tx, connectionId: string, venues: { venueId: string; relation: string }[]) {
    await tx.networkConnectionVenue.deleteMany({ where: { connectionId } });
    if (!venues.length) return;
    await tx.networkConnectionVenue.createMany({
      data: venues.map((venue) => ({ connectionId, venueId: venue.venueId, relation: venue.relation }))
    });
  }

  async create(artistId: string, input: NetworkConnectionCreateInput, actor: Actor) {
    const id = await this.prisma.client.$transaction(async (tx) => {
      const nameKey = networkNameKey(input.name);
      const existing = await tx.networkConnection.findFirst({ where: { artistId, kind: input.kind, nameKey }, select: { id: true } });
      if (existing) throw new ConflictException("Already in your network.");
      await this.ownedVenues(tx, artistId, input.venues);
      await this.ownedIntroducer(tx, artistId, input.introducedById, null);
      let contactId = input.contactId ? await this.ownedContact(tx, artistId, input.contactId) : null;
      if (input.contact) {
        const contact = await tx.contact.create({
          data: {
            artistId, contactKind: "general", fullName: input.contact.fullName, email: input.contact.email,
            role: NETWORK_KIND_LABELS[input.kind]
          }
        });
        contactId = contact.id;
      }
      let row;
      try {
        row = await tx.networkConnection.create({
          data: {
            artistId, kind: input.kind, status: "active", name: input.name.trim(), nameKey,
            sceneRole: input.kind === "scene" ? input.sceneRole ?? null : null,
            contactId, homeCity: input.homeCity?.trim() || null, genres: input.genres ?? [],
            reach: input.reach ?? null, link: input.link ?? null, introducedById: input.introducedById ?? null,
            introducedByNote: input.introducedByNote?.trim() || null, notes: input.notes?.trim() || null
          }
        });
      } catch (error) {
        if (duplicate(error)) throw new ConflictException("Already in your network.");
        throw error;
      }
      if (input.venues?.length) await this.writeVenues(tx, row.id, input.venues);
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "NetworkConnection", aggregateId: row.id, action: "network.connection_created",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { kind: input.kind, name: input.name.trim() }
        }
      });
      return row.id;
    });
    return this.get(artistId, id, new Date(), actor.actorOperatorId);
  }

  async update(artistId: string, id: string, input: NetworkConnectionPatchInput, actor: Actor) {
    await this.prisma.client.$transaction(async (tx) => {
      const current = await tx.networkConnection.findFirst({ where: { id, artistId }, select: { id: true, kind: true, name: true, doNotContact: true } });
      if (!current) throw new NotFoundException("Connection not found.");
      if (input.sceneRole && current.kind !== "scene") throw new BadRequestException("Only scene connections have a role.");
      await this.ownedVenues(tx, artistId, input.venues);
      await this.ownedIntroducer(tx, artistId, input.introducedById, id);
      const data: Prisma.NetworkConnectionUpdateInput = {};
      if (input.name) {
        const nameKey = networkNameKey(input.name);
        const clash = await tx.networkConnection.findFirst({ where: { artistId, kind: current.kind, nameKey, NOT: { id } }, select: { id: true } });
        if (clash) throw new ConflictException("Already in your network.");
        data.name = input.name.trim();
        data.nameKey = nameKey;
      }
      if (input.sceneRole !== undefined) data.sceneRole = input.sceneRole;
      if (input.contactId) data.contact = { connect: { id: await this.ownedContact(tx, artistId, input.contactId) } };
      if (input.contactId === null) data.contact = { disconnect: true };
      if (input.contact) {
        const contact = await tx.contact.create({
          data: { artistId, contactKind: "general", fullName: input.contact.fullName, email: input.contact.email, role: NETWORK_KIND_LABELS[current.kind] }
        });
        data.contact = { connect: { id: contact.id } };
      }
      if (input.homeCity !== undefined) data.homeCity = input.homeCity?.trim() || null;
      if (input.genres) data.genres = input.genres;
      if (input.reach !== undefined) data.reach = input.reach;
      if (input.link !== undefined) data.link = input.link;
      if (input.introducedById) data.introducedBy = { connect: { id: input.introducedById } };
      if (input.introducedById === null) data.introducedBy = { disconnect: true };
      if (input.introducedByNote !== undefined) data.introducedByNote = input.introducedByNote?.trim() || null;
      if (input.notes !== undefined) data.notes = input.notes?.trim() || null;
      if (input.status) data.status = input.status;
      if (input.doNotContact !== undefined) {
        data.doNotContact = input.doNotContact;
        data.doNotContactAt = input.doNotContact ? new Date() : null;
        data.doNotContactReason = input.doNotContact ? (input.doNotContactReason?.trim() || null) : null;
      } else if (input.doNotContactReason !== undefined && current.doNotContact) {
        data.doNotContactReason = input.doNotContactReason.trim() || null;
      }
      try {
        if (Object.keys(data).length) await tx.networkConnection.update({ where: { id }, data });
      } catch (error) {
        if (duplicate(error)) throw new ConflictException("Already in your network.");
        throw error;
      }
      if (input.venues) await this.writeVenues(tx, id, input.venues);
      const changed = Object.keys(input).filter((key) => key !== "contact");
      if (input.contact) changed.push("contact");
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "NetworkConnection", aggregateId: id, action: "network.connection_updated",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { changed }
        }
      });
    });
    return this.get(artistId, id, new Date(), actor.actorOperatorId);
  }

  async logTouch(artistId: string, id: string, input: NetworkTouchCreateInput, actor: Actor, now = new Date()) {
    await this.prisma.client.$transaction(async (tx) => {
      const connection = await tx.networkConnection.findFirst({
        where: { id, artistId }, select: { id: true, doNotContactReason: true, contact: { select: { email: true, artistId: true } } }
      });
      if (!connection) throw new NotFoundException("Connection not found.");
      const email = connection.contact?.artistId === artistId ? connection.contact.email : null;
      const stop = input.kind === "reply_logged" && (input.outcome === "asked_to_stop" || input.optOut === true);
      const optOut = stop ? bookingOptOutSchema.safeParse({ kind: "email", value: email ?? "" }) : null;
      if (stop && !optOut?.success) throw new BadRequestException("Add an email before recording an opt-out.");
      const outcome = input.kind === "reply_logged" ? (input.outcome ?? (input.optOut ? "asked_to_stop" : null)) : null;
      const touch = await tx.networkTouch.create({
        data: {
          artistId, connectionId: id, kind: input.kind, occurredAt: noon(input.occurredOn),
          summary: input.summary, outcome, reopensSequence: input.kind === "note" && input.reopen === true,
          createdByOperatorId: actor.actorOperatorId
        }
      });
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "NetworkConnection", aggregateId: id, action: "network.touch_logged",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { touchId: touch.id, kind: input.kind, optOut: Boolean(stop), outcome: outcome ?? null }
        }
      });
      if (optOut?.success) {
        await tx.networkConnection.update({
          where: { id },
          data: { doNotContact: true, doNotContactAt: now, doNotContactReason: connection.doNotContactReason ?? "Asked us to stop." }
        });
        const row = await tx.bookingOptOut.upsert({
          where: { artistId_kind_value: { artistId, kind: "email", value: optOut.data.value } },
          create: { artistId, kind: "email", value: optOut.data.value, source: "manual" },
          update: {}
        });
        await cancelCampaignFollowUps(tx, artistId, { optOut: optOut.data, reason: "opted_out" }, actor);
        await tx.auditEvent.create({
          data: {
            artistId, aggregateType: "booking_agent", aggregateId: row.id, action: "opt_out_added",
            actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
            metadata: { kind: "email", value: optOut.data.value }
          }
        });
      }
    });
    return this.get(artistId, id, new Date(), actor.actorOperatorId);
  }

  async openLedger(artistId: string, id: string, input: NetworkLedgerCreateInput, actor: Actor) {
    await this.prisma.client.$transaction(async (tx) => {
      const connection = await tx.networkConnection.findFirst({ where: { id, artistId }, select: { id: true } });
      if (!connection) throw new NotFoundException("Connection not found.");
      const entry = await tx.networkLedgerEntry.create({
        data: {
          artistId, connectionId: id, direction: input.direction, what: input.what,
          openedOn: noon(input.openedOn), createdByOperatorId: actor.actorOperatorId
        }
      });
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "NetworkConnection", aggregateId: id, action: "network.ledger_opened",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { entryId: entry.id, direction: input.direction }
        }
      });
    });
    return this.get(artistId, id, new Date(), actor.actorOperatorId);
  }

  async settleLedger(artistId: string, entryId: string, settledOn: string, actor: Actor) {
    const connectionId = await this.prisma.client.$transaction(async (tx) => {
      const entry = await tx.networkLedgerEntry.findFirst({ where: { id: entryId, artistId }, select: { id: true, connectionId: true, settledOn: true } });
      if (!entry) throw new NotFoundException("Ledger entry not found.");
      if (entry.settledOn) throw new ConflictException("Already settled.");
      await tx.networkLedgerEntry.update({ where: { id: entry.id }, data: { settledOn: noon(settledOn) } });
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "NetworkConnection", aggregateId: entry.connectionId, action: "network.ledger_settled",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { entryId: entry.id, settledOn }
        }
      });
      return entry.connectionId;
    });
    return this.get(artistId, connectionId, new Date(), actor.actorOperatorId);
  }

  /**
   * One pending Gmail draft. Refused unless the nudge policy says a starter or
   * a nudge is due right now. Approval, execution and sending stay on the
   * existing Approvals path; this method never sends.
   */
  async prepare(artistId: string, connectionId: string, input: NetworkPrepareInput, actor: Actor, now = new Date()) {
    const createdIds: string[] = [];
    const result = await this.prisma.client.$transaction(async (tx) => {
      const loaded = await this.load(tx, artistId, now, connectionId);
      const composed = this.compose(loaded);
      const row = composed.rows.find((item) => item.id === connectionId);
      if (!row) throw new NotFoundException("Connection not found.");
      if (row.nextStep.state !== "starter" && row.nextStep.state !== "nudge") {
        const why = networkNextStepLabel(row.nextStep) ?? "This note is not ready.";
        throw new ConflictException(`${why} Nothing was prepared.`);
      }
      const email = row.email;
      if (!email) throw new ConflictException("Add an email to start. Nothing was prepared.");
      // Compare the actual address, not the dedupe key (which strips plus tags).
      if (input.expectedRecipient !== undefined && input.expectedRecipient !== email) {
        throw new ConflictException("The recipient changed. Review the current address. Nothing was prepared.");
      }
      const connection = loaded.connections.find((item) => item.id === connectionId);
      if (!connection) throw new NotFoundException("Connection not found.");
      await assertVenuesContactable(tx, artistId, staffedVenueIds(connection));
      await assertNotOptedOut(tx, artistId, [email], "Nothing was prepared.");
      // Generated requests use the current voice. Edited copy must match its preview.
      if ((input.body || input.expectedIdentityKey !== undefined) && input.expectedIdentityKey !== row.draftFacts.identityKey) {
        throw new ConflictException("The band or signer changed. Review a fresh draft. Nothing was prepared.");
      }
      if (Boolean(input.subject) !== Boolean(input.body)) {
        throw new BadRequestException("Edit the subject and the note together, or leave both blank. Nothing was prepared.");
      }
      if (input.ask && !NETWORK_ASKS_BY_KIND[row.kind].includes(input.ask)) {
        throw new BadRequestException("That ask does not fit this connection.");
      }
      const ask: NetworkAskValue = input.ask ?? defaultNetworkAsk(row.kind);
      const role = row.nextStep.state === "nudge" ? "nudge" : "starter";
      const template = role === "nudge"
        ? networkNudgeDraft({
          signerName: row.draftFacts.signerName, artistName: row.draftFacts.artistName, theirName: row.name, firstName: row.draftFacts.firstName,
          kind: row.kind, starterSubject: row.draftFacts.starterSubject ?? `Hello from ${row.draftFacts.artistName}`
        })
        : conversationStarterDraft({ ...row.draftFacts, ask });
      const written = input.subject && input.body
        ? { subject: input.subject, body: input.body, evidence: template.evidence }
        : template;
      const problems = networkDraftProblems(written, role, row.draftFacts.signerName ?? row.draftFacts.artistName);
      if (problems.includes("signature")) throw new BadRequestException("Use the signature shown for this band. Nothing was prepared.");
      if (problems.length) throw new BadRequestException("Nothing was prepared.");
      if (input.subject && input.body) {
        // Template drafts only state claims they have evidence for. A person's
        // edit can add one, so check the words against the same record.
        const claims = networkDraftClaimProblems(written, row.draftFacts);
        if (claims.length) {
          throw new BadRequestException(`The edited note makes a claim the record doesn't support: ${claims.join("; ")}. Nothing was prepared.`);
        }
      }
      const hooked = networkDraftNeedsComplianceFooter(row.kind, ask)
        ? withComplianceHooks(written, this.compliance())
        : { ...written, headers: undefined as Record<string, string> | undefined };
      if (bookingCopyLintViolations(hooked.subject).length || bookingCopyLintViolations(hooked.body).length) {
        throw new BadRequestException("Nothing was prepared.");
      }
      const touch = await tx.networkTouch.create({
        data: {
          artistId, connectionId, kind: role === "nudge" ? "nudge_drafted" : "starter_drafted",
          ask, occurredAt: now, summary: hooked.subject.slice(0, 500), createdByOperatorId: actor.actorOperatorId
        }
      });
      const headers = hooked.headers && Object.keys(hooked.headers).length ? hooked.headers : undefined;
      const [approval] = await this.approvals.createMany(artistId, [{
        title: `${row.nextStep.state === "nudge" ? "Draft nudge" : "Draft hello"} - ${row.name} (${NETWORK_ASK_LABELS[ask]})`,
        actionType: "outbound_email_batch",
        payload: {
          networkIdentityKey: row.draftFacts.identityKey,
          drafts: [{ message: { to: email, subject: hooked.subject, body: hooked.body, ...(headers ? { headers } : {}) } }]
        },
        sourceKey: networkSourceKey(connectionId, touch.id),
        proposedBy: actor.actorLabel,
        actorOperatorId: actor.actorOperatorId
      }], { tx, collectCreatedIds: createdIds });
      if (!approval) throw new ConflictException("Nothing was prepared.");
      await tx.networkTouch.update({ where: { id: touch.id }, data: { approvalRequestId: approval.id } });
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "NetworkConnection", aggregateId: connectionId,
          action: row.nextStep.state === "nudge" ? "network.nudge_prepared" : "network.starter_prepared",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { approvalId: approval.id, touchId: touch.id, ask }
        }
      });
      return {
        approval: { id: approval.id, status: approval.status },
        preview: { subject: hooked.subject, body: hooked.body },
        evidence: template.evidence,
        step: serializeStep(row.nextStep)
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    this.approvals.notifyCreatedApprovals(artistId, createdIds);
    return result;
  }

  async sentReview(artistId: string, touchId: string) {
    const touch = await this.prisma.client.networkTouch.findFirst({
      where: { id: touchId, artistId }, select: confirmationSelect
    });
    if (!touch) throw new NotFoundException("Touch not found.");
    if (touch.sentAt) throw new ConflictException("Already marked sent. Refresh to see the recorded time.");
    return confirmedEnvelope(artistId, touch);
  }

  /**
   * Record that a person sent the Gmail draft. Idempotent. Nothing here sends mail.
   * The time must not be in the future (2 minutes of clock drift allowed) and
   * not before the draft existed or before its approval executed. The recipient
   * is the address on the approved draft, not whoever the contact is today.
   */
  async markSent(artistId: string, touchId: string, input: NetworkMarkSentInput, actor: Actor, now = new Date()) {
    const requested = input.sentAt ? new Date(input.sentAt) : now;
    if (Number.isNaN(requested.getTime()) || requested.getTime() > now.getTime() + MARK_SENT_CLOCK_TOLERANCE_MS) {
      throw new BadRequestException("Sent time can't be in the future.");
    }
    const sentAt = requested.getTime() > now.getTime() ? now : requested;
    const connectionId = await this.prisma.client.$transaction(async (tx) => {
      const touch = await tx.networkTouch.findFirst({
        where: { id: touchId, artistId },
        select: confirmationSelect
      });
      if (!touch) throw new NotFoundException("Touch not found.");
      if (!isOutboundTouch(touch.kind)) throw new BadRequestException("Only a drafted hello or nudge can be marked sent.");
      if (touch.sentAt) return touch.connectionId;
      if (touch.approvalRequest?.status !== "executed") {
        throw new ConflictException("Execute the draft in Approvals before marking it sent.");
      }
      if (sentAt.getTime() < touch.createdAt.getTime()) {
        throw new BadRequestException("Sent time can't be before the draft was prepared.");
      }
      const executedAt = touch.approvalRequest.executionAttemptedAt;
      const { recipient: sentTo, reviewKey } = confirmedEnvelope(artistId, touch);
      if (input.reviewKey !== reviewKey) {
        throw new ConflictException("The draft changed. Close and review it again. Nothing was marked sent.");
      }
      if (!executedAt || sentAt.getTime() < executedAt.getTime()) {
        throw new BadRequestException("Sent time can't be before the draft was executed in Approvals.");
      }
      // Two operators may read the same pending touch. Only the first write
      // can start the follow-up clock and record the confirmation audit.
      const identity = {
        id: touch.id, artistId, connectionId: touch.connectionId, kind: touch.kind,
        approvalRequestId: touch.approvalRequest.id
      };
      const written = await tx.networkTouch.updateMany({
        where: {
          ...identity, sentAt: null,
          // Check the reviewed contact again in the write statement, including
          // the case where a previously unlinked connection gained a contact.
          connection: {
            artistId,
            contact: touch.connection.contact
              ? { artistId, email: touch.connection.contact.email }
              : null
          },
          approvalRequest: { artistId, status: "executed", updatedAt: touch.approvalRequest.updatedAt }
        },
        data: { sentAt, sentTo }
      });
      if (!written.count) {
        const current = await tx.networkTouch.findFirst({ where: identity, select: { sentAt: true } });
        if (current?.sentAt) return touch.connectionId;
        throw new ConflictException("The draft changed. Reload before marking it sent.");
      }
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "NetworkConnection", aggregateId: touch.connectionId, action: "network.touch_marked_sent",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { touchId: touch.id, sentAt: sentAt.toISOString(), sentTo }
        }
      });
      return touch.connectionId;
    });
    return this.get(artistId, connectionId, new Date(), actor.actorOperatorId);
  }

  /** Turn discovery event titles into suggested bands. Never writes a contact or an active row. */
  async refreshSuggestions(artistId: string, actor: Actor) {
    return this.prisma.client.$transaction(async (tx) => {
      const artist = await tx.artist.findFirst({ where: { id: artistId }, select: { name: true } });
      if (!artist) throw new NotFoundException("Band not found.");
      const prospects = await tx.bookingProspect.findMany({
        where: { artistId, kind: "venue", status: { not: "disqualified" } },
        select: { id: true, name: true, venueId: true, sourceMetadata: true }
      });
      const buckets = new Map<string, { name: string; venues: { prospectId: string; venueId?: string; name: string; dates: string[] }[] }>();
      for (const prospect of prospects) {
        const sources = asObject(asObject(prospect.sourceMetadata).discoverySources);
        const acts: string[] = [];
        const dates: string[] = [];
        for (const source of Object.values(sources)) {
          const row = asObject(source);
          if (Array.isArray(row.recentActs)) for (const act of row.recentActs) if (typeof act === "string") acts.push(act);
          if (Array.isArray(row.recentShows)) for (const date of row.recentShows) if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) dates.push(date);
        }
        for (const name of [...new Set(acts.flatMap((act) => splitActNames(act, artist.name)))]) {
          const nameKey = networkNameKey(name);
          const bucket = buckets.get(nameKey) ?? { name, venues: [] };
          bucket.venues.push({
            prospectId: prospect.id,
            ...(prospect.venueId ? { venueId: prospect.venueId } : {}),
            name: prospect.name,
            dates: [...new Set(dates)].sort()
          });
          buckets.set(nameKey, bucket);
        }
      }
      let created = 0;
      let updated = 0;
      const picked = [...buckets.entries()].sort((a, b) => b[1].venues.length - a[1].venues.length || a[1].name.localeCompare(b[1].name)).slice(0, 50);
      for (const [nameKey, bucket] of picked) {
        const existing = await tx.networkConnection.findUnique({
          where: { artistId_kind_nameKey: { artistId, kind: "band", nameKey } },
          select: { id: true, status: true }
        });
        if (existing && existing.status !== "suggested") continue;
        const sourceMetadata = { source: "discovery", venues: bucket.venues };
        const connectionId = existing
          ? existing.id
          : (await tx.networkConnection.create({
            data: { artistId, kind: "band", status: "suggested", name: bucket.name, nameKey, sourceMetadata }
          })).id;
        if (existing) {
          await tx.networkConnection.update({ where: { id: existing.id }, data: { sourceMetadata } });
          updated += 1;
        } else created += 1;
        for (const venue of bucket.venues) {
          if (!venue.venueId) continue;
          const owned = await tx.venue.findFirst({ where: { id: venue.venueId, artistId }, select: { id: true } });
          if (!owned) continue;
          const lastSeenOn = dayStamp(venue.dates);
          await tx.networkConnectionVenue.upsert({
            where: { connectionId_venueId: { connectionId, venueId: venue.venueId } },
            create: { connectionId, venueId: venue.venueId, relation: "played", lastSeenOn },
            update: { relation: "played", ...(lastSeenOn ? { lastSeenOn } : {}) }
          });
        }
      }
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "NetworkConnection", aggregateId: artistId, action: "network.suggestions_refreshed",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { created, updated }
        }
      });
      return { created, updated };
    });
  }
}
