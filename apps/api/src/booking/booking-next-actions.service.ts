import { Injectable } from "@nestjs/common";
import {
  bandCalendarDay,
  bandDay,
  bandTimeZone,
  bookingNextAction,
  bookingNextActionNeedsPerson,
  campaignIntentToReply,
  isBookingOptedOut,
  offerChecks,
  type BookingNextActionDecision,
  type BookingNextActionFact,
  type BookingNextActionStage,
  type CampaignReplyIntent,
  type OfferCheckInput,
  type OfferCheckView,
  type OfferMove
} from "@storyboard/shared";
import { ApprovalStatus, BookingCampaignRecipientStatus, DealStatus } from "../generated/prisma/enums";
import { bandRulesFromRow } from "./band-rules.service";
import { OfferCoachService } from "./offer-coach.service";
import { PrismaService } from "../prisma/prisma.service";

const DAY_MS = 86_400_000;
const OPEN_DEALS = [DealStatus.draft, DealStatus.proposed, DealStatus.negotiating];
const PENDING = [ApprovalStatus.proposed, ApprovalStatus.pending];
const CALL_TIERS = new Set(["regular", "warm"]);

export type BookingNextActionItem = BookingNextActionDecision & {
  id: string;
  title: string;
  venueName: string | null;
  href: "/booking";
};

export type BookingNextActionsView = {
  items: BookingNextActionItem[];
  /** Items that need a person, useful for Today. */
  needsPerson: BookingNextActionItem[];
  generatedAt: string;
  /** Band-local today the decisions used, and the band zone. */
  today: string;
  timeZone: string;
};

const daysSince = (from: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS));

/** The Offer Check move for each booking with an open offer. A saved deal beats a reply that named terms. */
export function movesByOpportunity(views: readonly OfferCheckView[]) {
  const rank = (view: OfferCheckView) => (view.source === "deal" ? 0 : view.source === "campaign" ? 1 : 2);
  const moves = new Map<string, OfferMove>();
  for (const view of [...views].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))) {
    if (view.opportunityId && view.move && !moves.has(view.opportunityId)) moves.set(view.opportunityId, view.move);
  }
  return moves;
}

/**
 * This band's open bookings, each with one next step and the reason for it.
 * An open offer's step is the shared Offer Check move, so this list and Offer
 * Check always agree. Read-only; titles and venue names only.
 */
@Injectable()
export class BookingNextActionsService {
  constructor(private readonly prisma: PrismaService, private readonly offers: OfferCoachService) {}

  /** Offer Check views, so callers that show offers and next actions read one set of moves. */
  offerViews(artistId: string, now = new Date()) {
    return this.offers.list(artistId, now);
  }

  async list(artistId: string, now = new Date(), offerViews?: readonly OfferCheckView[]): Promise<BookingNextActionsView> {
    const db = this.prisma.client;
    const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    const timeZone = bandTimeZone(settings?.timezone);
    const today = bandDay(now, timeZone);
    const localDay = (value: Date | null) => (value ? bandCalendarDay(value, timeZone) : null);
    const bookings = await db.bookingOpportunity.findMany({
      where: { artistId, stage: { notIn: ["confirmed", "closed"] } },
      select: {
        id: true,
        title: true,
        stage: true,
        targetDate: true,
        holdExpiresOn: true,
        venue: { where: { artistId }, select: { name: true, relationshipTier: true, doNotContact: true, nextContactAt: true } }
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }]
    });
    const ids = bookings.map((row) => row.id);
    const [recipients, deals, approvals, rulesRow, optOutRows, views] = await Promise.all([
      ids.length
        ? db.bookingCampaignRecipient.findMany({
            where: { campaign: { artistId }, prospect: { artistId }, opportunityId: { in: ids } },
            select: {
              opportunityId: true,
              status: true,
              followUpDueAt: true,
              followUpCount: true,
              lastFollowUpAt: true,
              contact: { where: { artistId }, select: { email: true } },
              deliveries: { where: { artistId }, select: { sentAt: true }, orderBy: { sentAt: "desc" }, take: 1 },
              replies: {
                where: { artistId },
                select: { intent: true, confidence: true, receivedAt: true },
                orderBy: { receivedAt: "desc" },
                take: 1
              }
            }
          })
        : Promise.resolve([]),
      ids.length
        ? db.dealOffer.findMany({
            where: { artistId, opportunityId: { in: ids }, status: { in: OPEN_DEALS } },
            select: { id: true, title: true, status: true, offerAmountMinor: true, currency: true, performanceDate: true, opportunityId: true }
          })
        : Promise.resolve([]),
      ids.length
        ? db.approvalRequest.findMany({
            where: { artistId, opportunityId: { in: ids }, status: { in: PENDING } },
            select: { opportunityId: true }
          })
        : Promise.resolve([]),
      db.bandBookingRules.findUnique({ where: { artistId } }),
      db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true, source: true } }),
      offerViews ?? (ids.length ? this.offers.list(artistId, now) : Promise.resolve([]))
    ]);
    const moves = movesByOpportunity(views);
    // Hard bounces keep their own drop copy. Reply/manual/domain blocks use optedOut.
    const bouncedEmails = new Set(
      optOutRows.filter((row) => row.kind === "email" && row.source === "bounce").map((row) => row.value.trim().toLowerCase())
    );
    const optOuts = optOutRows.filter((row) => row.source !== "bounce").map(({ kind, value }) => ({ kind, value }));

    const byBooking = new Map<string, typeof recipients>();
    for (const row of recipients) {
      if (!row.opportunityId) continue;
      const list = byBooking.get(row.opportunityId) ?? [];
      list.push(row);
      byBooking.set(row.opportunityId, list);
    }
    const pending = new Set(approvals.map((row) => row.opportunityId).filter((id): id is string => Boolean(id)));
    const rules = bandRulesFromRow(rulesRow);
    const offerInputs: OfferCheckInput[] = deals.map((deal) => ({
      id: deal.id,
      title: deal.title,
      status: deal.status,
      feeMinor: deal.offerAmountMinor,
      currency: deal.currency,
      date: localDay(deal.performanceDate)
    }));
    const checks = offerChecks(offerInputs, rules, Boolean(rulesRow?.approvedAt), Boolean(rulesRow));
    const dealByOpportunity = new Map<string, (typeof deals)[number]>();
    for (const deal of deals) {
      if (deal.opportunityId && !dealByOpportunity.has(deal.opportunityId)) dealByOpportunity.set(deal.opportunityId, deal);
    }

    const items: BookingNextActionItem[] = [];
    for (const booking of bookings) {
      const rows = byBooking.get(booking.id) ?? [];
      const latestReply = rows
        .flatMap((row) => row.replies)
        .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())[0];
      const lastTouch = rows.reduce<Date | null>((latest, row) => {
        const points = [row.lastFollowUpAt, row.deliveries[0]?.sentAt].filter((value): value is Date => value instanceof Date);
        for (const point of points) if (!latest || point > latest) latest = point;
        return latest;
      }, null);
      const deal = dealByOpportunity.get(booking.id);
      const check = deal ? checks[deal.id] : undefined;
      const move = moves.get(booking.id);
      const fact: BookingNextActionFact = {
        id: booking.id,
        title: booking.title,
        stage: booking.stage as BookingNextActionStage,
        targetDate: localDay(booking.targetDate),
        holdExpiresOn: localDay(booking.holdExpiresOn),
        daysSinceLastTouch: lastTouch ? daysSince(lastTouch, now) : null,
        followUpDue: rows.some((row) => row.followUpDueAt != null && row.followUpDueAt.getTime() <= now.getTime()),
        followUpCount: rows.reduce((max, row) => Math.max(max, row.followUpCount), 0),
        latestReply: campaignIntentToReply((latestReply?.intent ?? null) as CampaignReplyIntent),
        replyConfidence: latestReply?.confidence ?? null,
        declined: rows.some((row) => row.status === BookingCampaignRecipientStatus.declined),
        doNotContact: Boolean(booking.venue?.doNotContact),
        optedOut: rows.some((row) => {
          const email = row.contact?.email;
          return Boolean(email && isBookingOptedOut(email, optOuts));
        }),
        bounced: rows.some((row) => Boolean(row.contact?.email && bouncedEmails.has(row.contact.email.trim().toLowerCase()))),
        openOffer: deal
          ? {
              feeMinor: deal.offerAmountMinor,
              currency: deal.currency,
              belowFloor: check?.checks.some((item) => item.rule === "fee_floor" && item.status === "warn") ?? false,
              sameNightHigher: check?.highestForNight === false,
              move: move ?? null
            }
          : move
            ? { feeMinor: null, currency: move.counter?.currency ?? "USD", belowFloor: false, sameNightHigher: false, move }
            : null,
        repitchOn: booking.stage === "nurture" ? localDay(booking.venue?.nextContactAt ?? null) : null,
        pendingApproval: pending.has(booking.id),
        callPreferred: CALL_TIERS.has(booking.venue?.relationshipTier ?? ""),
        today
      };
      const decision = bookingNextAction(fact);
      items.push({
        ...decision,
        id: booking.id,
        title: booking.title,
        venueName: booking.venue?.name ?? null,
        href: "/booking"
      });
    }

    items.sort((a, b) => Number(bookingNextActionNeedsPerson(b.action)) - Number(bookingNextActionNeedsPerson(a.action)) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    return {
      items,
      needsPerson: items.filter((item) => bookingNextActionNeedsPerson(item.action)),
      generatedAt: now.toISOString(),
      today,
      timeZone
    };
  }
}
