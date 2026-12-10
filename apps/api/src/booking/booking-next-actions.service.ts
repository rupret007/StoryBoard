import { Injectable } from "@nestjs/common";
import {
  bookingNextAction,
  bookingNextActionNeedsPerson,
  campaignIntentToReply,
  isBookingOptedOut,
  offerChecks,
  type BookingNextActionDecision,
  type BookingNextActionFact,
  type BookingNextActionStage,
  type CampaignReplyIntent,
  type OfferCheckInput
} from "@storyboard/shared";
import { ApprovalStatus, BookingCampaignRecipientStatus, DealStatus } from "../generated/prisma/enums";
import { bandRulesFromRow } from "./band-rules.service";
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
};

const utcDay = (value: Date) => value.toISOString().slice(0, 10);
const daysSince = (from: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS));

/**
 * This band's open bookings, each with one next step and the reason for it.
 * Read-only; titles and venue names only (no contacts, notes, or addresses).
 */
@Injectable()
export class BookingNextActionsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(artistId: string, now = new Date()): Promise<BookingNextActionsView> {
    const db = this.prisma.client;
    const today = utcDay(now);
    const bookings = await db.bookingOpportunity.findMany({
      where: { artistId, stage: { notIn: ["confirmed", "closed"] } },
      select: {
        id: true,
        title: true,
        stage: true,
        targetDate: true,
        holdExpiresOn: true,
        venue: { where: { artistId }, select: { name: true, relationshipTier: true, doNotContact: true } }
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }]
    });
    const ids = bookings.map((row) => row.id);
    const [recipients, deals, approvals, rulesRow, optOutRows] = await Promise.all([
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
      db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true, source: true } })
    ]);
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
      date: deal.performanceDate ? utcDay(deal.performanceDate) : null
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
      const fact: BookingNextActionFact = {
        id: booking.id,
        title: booking.title,
        stage: booking.stage as BookingNextActionStage,
        targetDate: booking.targetDate ? utcDay(booking.targetDate) : null,
        holdExpiresOn: booking.holdExpiresOn ? utcDay(booking.holdExpiresOn) : null,
        daysSinceLastTouch: lastTouch ? daysSince(lastTouch, now) : null,
        followUpDue: rows.some((row) => row.followUpDueAt != null && row.followUpDueAt.getTime() <= now.getTime()),
        followUpCount: rows.reduce((max, row) => Math.max(max, row.followUpCount), 0),
        latestReply: campaignIntentToReply((latestReply?.intent ?? null) as CampaignReplyIntent),
        replyConfidence: latestReply?.confidence ?? null,
        declined: rows.some((row) => row.status === BookingCampaignRecipientStatus.declined),
        optedOut: Boolean(booking.venue?.doNotContact) || rows.some((row) => {
          const email = row.contact?.email;
          return Boolean(email && isBookingOptedOut(email, optOuts));
        }),
        bounced: rows.some((row) => Boolean(row.contact?.email && bouncedEmails.has(row.contact.email.trim().toLowerCase()))),
        openOffer: deal
          ? {
              feeMinor: deal.offerAmountMinor,
              currency: deal.currency,
              belowFloor: check?.checks.some((item) => item.rule === "fee_floor" && item.status === "warn") ?? false,
              sameNightHigher: check?.highestForNight === false
            }
          : null,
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
      generatedAt: now.toISOString()
    };
  }
}
