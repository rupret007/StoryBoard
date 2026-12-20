import { BadRequestException, Injectable } from "@nestjs/common";
import {
  draftAnonymizedProof,
  type AnonymizedProofDraft,
  type MonthlyWhatWorkedNumbers
} from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import { BandEventStatus, BandEventType, BookingCampaignDeliveryStatus, SettlementStatus } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function parseSummaryMonth(month?: string, now = new Date()): { month: string; start: Date; end: Date } {
  const value = month?.trim() || now.toISOString().slice(0, 7);
  if (!MONTH_PATTERN.test(value)) throw new BadRequestException("Choose a month in YYYY-MM format.");
  const start = new Date(`${value}-01T00:00:00.000Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { month: value, start, end };
}

@Injectable()
export class MonthlySummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  async build(artistId: string, month?: string, now = new Date()) {
    const window = parseSummaryMonth(month, now);
    const numbers = await this.numbers(artistId, window);
    return {
      generatedAt: now.toISOString(),
      ...numbers,
      proof: {
        status: "draft" as const,
        pendingOwnerApproval: true as const,
        published: false as const
      }
    };
  }

  async draftProof(
    artistId: string,
    actor: { id: string; email: string },
    month?: string,
    now = new Date()
  ): Promise<AnonymizedProofDraft & { generatedAt: string }> {
    const window = parseSummaryMonth(month, now);
    const numbers = await this.numbers(artistId, window);
    const forbidden = await this.identityTokens(artistId);
    const draft = draftAnonymizedProof(numbers, forbidden);
    await this.audit.log({
      artistId,
      aggregateType: "MonthlyProof",
      aggregateId: `${artistId}:${window.month}`,
      action: "monthly_proof.drafted",
      actorOperatorId: actor.id,
      actorLabel: actor.email,
      metadata: {
        month: window.month,
        status: draft.status,
        pendingOwnerApproval: true,
        published: false
      }
    });
    return { ...draft, generatedAt: now.toISOString() };
  }

  private async numbers(
    artistId: string,
    window: { month: string; start: Date; end: Date }
  ): Promise<MonthlyWhatWorkedNumbers> {
    const range = { gte: window.start, lt: window.end };
    const [pitchesSent, repliesReceived, showsBooked, settlements, payouts] = await Promise.all([
      this.prisma.client.bookingCampaignDelivery.count({
        where: { artistId, status: BookingCampaignDeliveryStatus.sent, sentAt: range }
      }),
      this.prisma.client.bookingReply.count({
        where: { artistId, receivedAt: range }
      }),
      this.prisma.client.bandEvent.count({
        where: {
          artistId,
          type: BandEventType.gig,
          status: { in: [BandEventStatus.confirmed, BandEventStatus.completed] },
          startsAt: range
        }
      }),
      this.prisma.client.settlement.findMany({
        where: { artistId, status: SettlementStatus.finalized, finalizedAt: range },
        select: { netMinor: true, currency: true }
      }),
      this.prisma.client.memberSplit.findMany({
        where: { paidAt: range, settlement: { artistId } },
        select: { amountMinor: true }
      })
    ]);

    const settlementNetMinor = settlements.length
      ? settlements.reduce((sum, row) => sum + row.netMinor, 0)
      : null;
    const payoutsMinor = payouts.length
      ? payouts.reduce((sum, row) => sum + row.amountMinor, 0)
      : null;

    return {
      month: window.month,
      pitchesSent,
      repliesReceived,
      showsBooked,
      settlementNetMinor,
      payoutsMinor,
      currency: settlements[0]?.currency ?? "USD"
    };
  }

  /** Loaded only so the draft sanitizer can strip them. Never returned. */
  private async identityTokens(artistId: string): Promise<string[]> {
    const [artist, members, venues, contacts] = await Promise.all([
      this.prisma.client.artist.findUnique({ where: { id: artistId }, select: { name: true, slug: true } }),
      this.prisma.client.bandMember.findMany({
        where: { artistId },
        select: { name: true, email: true }
      }),
      this.prisma.client.venue.findMany({
        where: { artistId },
        select: { name: true }
      }),
      this.prisma.client.contact.findMany({
        where: { artistId },
        select: { email: true, fullName: true }
      })
    ]);
    return [
      artist?.name,
      artist?.slug,
      ...members.flatMap((row) => [row.name, row.email]),
      ...venues.map((row) => row.name),
      ...contacts.flatMap((row) => [row.fullName, row.email])
    ].filter((value): value is string => Boolean(value && value.trim()));
  }
}
