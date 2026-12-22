import { Injectable } from "@nestjs/common";
import {
  BOOKING_MAX_FOLLOW_UPS,
  bandCalendarDay,
  bandDay,
  bandInstantDay,
  buildMarketPitchDesk,
  isBookingOptedOut,
  normalizeMailbox,
  outreachProfileLink,
  type MarketPitchDesk,
  type MarketPitchRecord,
  type MarketPitchRole,
  type MarketPitchScope
} from "@storyboard/shared";
import { isUnconfirmedFollowUpDelivery } from "../booking/follow-up-guard";
import { bookingSendEvidence } from "../booking/booking-send-evidence";
import { selectedGmailTracking } from "../booking/gmail-reply-tracking";
import { GOOGLE_CONNECTION_PROVIDER } from "../integrations/google-oauth.constants";
import type { Prisma } from "../generated/prisma/client";
import { crossBandOutreach } from "../networking/cross-band-outreach";
import { PrismaService } from "../prisma/prisma.service";

const PROSPECT_CAP = 80;
const OPEN_APPROVAL = new Set(["proposed", "pending", "approved"]);

/**
 * Read-only market pitch list. Prisma reads only: no model, webhook, mail, or calendar write.
 * The member id is the linked performer for this band, never a name or email match.
 */
@Injectable()
export class MarketPitchDeskService {
  constructor(private readonly prisma: PrismaService) {}

  async read(artistId: string, operatorId: string, now = new Date()): Promise<MarketPitchDesk> {
    const db = this.prisma.client;
    const [membership, member, settings] = await Promise.all([
      db.artistMembership.findUnique({
        where: { operatorId_artistId: { operatorId, artistId } },
        select: { role: true }
      }),
      db.bandMember.findFirst({
        where: { artistId, linkedOperatorId: operatorId, active: true },
        select: { id: true }
      }),
      db.bookingAgentSettings.findUnique({ where: { artistId }, select: { timeZone: true } })
    ]);
    const role: MarketPitchRole = membership?.role === "owner" ? "owner" : membership?.role === "member" ? "member" : "viewer";
    const zone = settings?.timeZone ?? null;
    const bandLocalDay = bandDay(now, zone);
    if (!membership || !member) {
      return buildMarketPitchDesk({
        scope: this.scope(artistId, "", role, bandLocalDay, null, { state: "disconnected", label: null }),
        records: []
      });
    }
    const [sprint, profile, tracking, connection] = await Promise.all([
      db.bookingMarketSprint.findFirst({
        where: { artistId, status: "active" },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        select: { id: true, name: true, city: true, region: true, targetDateWindowStart: true, targetDateWindowEnd: true }
      }),
      db.artistBookingProfile.findUnique({ where: { artistId }, select: { homeCity: true, homeRegion: true } }),
      selectedGmailTracking(db, artistId, operatorId),
      db.integrationConnection.findUnique({
        where: { artistId_provider: { artistId, provider: GOOGLE_CONNECTION_PROVIDER } },
        select: { accountLabel: true }
      })
    ]);
    const market = sprint
      ? { sprintId: sprint.id, name: sprint.name, city: sprint.city, region: sprint.region }
      : profile?.homeCity
        ? { sprintId: null, name: profile.homeCity, city: profile.homeCity, region: profile.homeRegion }
        : null;
    const senderState = tracking?.kind === "band" ? "connected" as const : tracking?.kind === "manual" ? "manual" as const : "disconnected" as const;
    const senderLabel = role === "viewer" || senderState === "disconnected"
      ? null
      : senderState === "manual"
        ? "Personal mailbox"
        : connection?.accountLabel ?? null;
    const scope = this.scope(artistId, member.id, role, bandLocalDay, market, { state: senderState, label: senderLabel }, sprint);
    if (!market?.city.trim()) return buildMarketPitchDesk({ scope, records: [] });

    const prospects = await db.bookingProspect.findMany({
      where: {
        artistId,
        status: { not: "disqualified" },
        OR: [
          ...(market.sprintId ? [
            { marketSprintId: market.sprintId },
            { campaignRecipients: { some: { campaign: { artistId, marketSprintId: market.sprintId } } } }
          ] : []),
          { city: { equals: market.city, mode: "insensitive" as const } }
        ]
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: PROSPECT_CAP,
      select: {
        id: true, artistId: true, name: true, city: true, region: true, status: true, venueId: true, marketSprintId: true, updatedAt: true, websiteUrl: true,
        venue: { select: { artistId: true, doNotContact: true } },
        contact: { select: { artistId: true, email: true } },
        opportunity: { select: { id: true, artistId: true, stage: true, targetDate: true, holdExpiresOn: true, event: { select: { artistId: true, status: true } } } },
        campaignRecipients: {
          where: { campaign: { artistId } },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          select: {
            id: true, status: true, followUpDueAt: true, followUpCount: true, manualSendReportedAt: true, updatedAt: true,
            contact: { select: { artistId: true, email: true } },
            opportunity: { select: { id: true, artistId: true, stage: true, targetDate: true, holdExpiresOn: true, event: { select: { artistId: true, status: true } } } },
            campaign: { select: { id: true, artistId: true, status: true, marketSprintId: true } },
            replies: { where: { artistId }, orderBy: [{ receivedAt: "desc" }, { id: "asc" }], take: 1, select: { id: true, receivedAt: true } },
            deliveries: {
              where: { artistId },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              take: 8,
              select: {
                status: true, providerMessageId: true, sentAt: true, attemptedAt: true, createdAt: true,
                approval: { select: { id: true, artistId: true, status: true, actionType: true, payload: true, executionAttemptedAt: true } }
              }
            }
          }
        }
      }
    });
    const emails = prospects.flatMap((prospect) => this.emails(artistId, prospect));
    const [optOuts, overlaps] = await Promise.all([
      db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } }),
      role === "owner" ? crossBandOutreach(db as Prisma.TransactionClient, artistId, operatorId, emails, now) : Promise.resolve(new Set<string>())
    ]);
    let regionLeftOut = 0;
    const records: MarketPitchRecord[] = [];
    for (const prospect of prospects) {
      if (prospect.artistId !== artistId) continue;
      const onSprint = Boolean(market.sprintId && (prospect.marketSprintId === market.sprintId || prospect.campaignRecipients.some((row) => row.campaign.marketSprintId === market.sprintId && row.campaign.artistId === artistId)));
      const cityMatch = prospect.city.trim().toLowerCase() === market.city.trim().toLowerCase();
      const regionConflict = Boolean(market.region?.trim() && prospect.region?.trim() && market.region.trim().toLowerCase() !== prospect.region.trim().toLowerCase());
      if (!onSprint && (!cityMatch || regionConflict)) {
        if (regionConflict) regionLeftOut += 1;
        continue;
      }
      records.push(this.toRecord(artistId, prospect, zone, optOuts, overlaps, tracking?.kind === "band" ? tracking.mailboxId : null));
    }
    return buildMarketPitchDesk({
      scope,
      records,
      notes: { incomplete: prospects.length >= PROSPECT_CAP, regionLeftOut }
    });
  }

  private scope(
    artistId: string,
    memberId: string,
    role: MarketPitchRole,
    bandLocalDay: string,
    market: { sprintId: string | null; name: string; city: string; region: string | null } | null,
    sender: MarketPitchScope["sender"],
    sprint?: { targetDateWindowStart: Date | null; targetDateWindowEnd: Date | null } | null
  ): MarketPitchScope {
    return {
      artistId,
      memberId,
      role,
      market: market ?? { sprintId: null, name: "", city: "", region: null },
      dateWindow: {
        start: sprint?.targetDateWindowStart ? bandCalendarDay(sprint.targetDateWindowStart, null) : null,
        end: sprint?.targetDateWindowEnd ? bandCalendarDay(sprint.targetDateWindowEnd, null) : null
      },
      bandLocalDay,
      sender
    };
  }

  private emails(artistId: string, prospect: { contact: { artistId: string; email: string | null } | null; campaignRecipients: { contact: { artistId: string; email: string | null } | null }[] }) {
    const values = [prospect.contact, ...prospect.campaignRecipients.map((row) => row.contact)]
      .flatMap((contact) => contact?.artistId === artistId && contact.email ? [contact.email] : []);
    return values;
  }

  private toRecord(
    artistId: string,
    prospect: ProspectRow,
    zone: string | null,
    optOuts: { kind: "email" | "domain"; value: string }[],
    overlaps: Set<string>,
    selectedMailboxId: string | null
  ): MarketPitchRecord {
    const mailbox = this.mailbox(artistId, prospect);
    const opportunity = [prospect.opportunity, ...prospect.campaignRecipients.map((row) => row.opportunity)]
      .find((row) => row && row.artistId === artistId) ?? null;
    const stage = opportunity?.stage ?? null;
    const eventConfirmed = opportunity?.event?.artistId === artistId && (opportunity.event.status === "confirmed" || opportunity.event.status === "completed");
    const recipients = prospect.campaignRecipients.filter((row) => row.campaign.artistId === artistId);
    const reply = recipients.flatMap((row) => row.replies).sort((left, right) => right.receivedAt.getTime() - left.receivedAt.getTime())[0] ?? null;
    const deliveries = recipients.flatMap(row => row.deliveries.map(delivery => ({
      ...delivery, recipientId: row.id,
      ...bookingSendEvidence(delivery, artistId, row.campaign.id, row.id)
    })));
    const sent = deliveries.filter(row => row.status === "sent").sort((a, b) =>
      (b.sentAt?.getTime() ?? 0) - (a.sentAt?.getTime() ?? 0) ||
      a.recipientId.localeCompare(b.recipientId) || a.approval.id.localeCompare(b.approval.id));
    const providerSent = sent.find(row => row.receipt === "verified");
    const simulation = sent.find(row => row.receipt === "simulation");
    const draft = deliveries.filter((row) => row.status === "drafted").sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime()).at(-1) ?? null;
    const pending = deliveries.find((row) => row.status === "pending" && row.approval.artistId === artistId && OPEN_APPROVAL.has(row.approval.status) && !row.approval.executionAttemptedAt) ?? null;
    const reported = recipients.filter(row => row.manualSendReportedAt)
      .sort((a, b) => b.manualSendReportedAt!.getTime() - a.manualSendReportedAt!.getTime() || a.id.localeCompare(b.id))[0];
    const manualOn = reported?.manualSendReportedAt ?? null;
    const preferReport = manualOn && (!providerSent?.sentAt || manualOn >= providerSent.sentAt);
    const lastSentAt = preferReport ? manualOn : providerSent?.sentAt;
    const lastRecipient = preferReport ? reported : recipients.find(row => row.id === providerSent?.recipientId);
    const followUpOn = lastRecipient?.followUpDueAt ?? null;
    const ready = recipients.find((row) => row.status === "ready");
    const currentMailbox = mailbox ? normalizeMailbox(mailbox) : "";
    const contactChanged = Boolean(currentMailbox && deliveries.some(row =>
      row.receipt !== "simulation" && row.address && normalizeMailbox(row.address) !== currentMailbox));
    const missing = recipients.find(row => row.status === "sent" && !row.manualSendReportedAt &&
      !row.deliveries.some(delivery => delivery.status === "sent"));
    // Recipient edits can reorder the query. Use the attempt itself, falling
    // back to the approval claim and then queue time for older records.
    const attempts = deliveries.map(row => ({
      ...row, time: row.attemptedAt ?? row.approval.executionAttemptedAt ?? row.createdAt
    })).sort((a, b) => b.time.getTime() - a.time.getTime() ||
      a.recipientId.localeCompare(b.recipientId) || a.approval.id.localeCompare(b.approval.id));
    const unconfirmed = attempts.find(row => row.receipt === "unconfirmed" || row.status === "unknown" ||
      row.status === "sending" || isUnconfirmedFollowUpDelivery(row) ||
      (row.status === "pending" && row.approval.executionAttemptedAt && row.approval.status !== "executed"));
    const sendFailed = attempts.find(row => row.status === "failed");
    const uncertainId = unconfirmed?.recipientId ?? missing?.id;
    const blockedTime = unconfirmed?.time ?? (missing ? null : sendFailed?.time);
    const evidenceTime = uncertainId || sendFailed ? blockedTime :
      pending?.createdAt ?? lastSentAt ?? draft?.createdAt ?? simulation?.sentAt ?? ready?.updatedAt;
    const recipientId = uncertainId ?? sendFailed?.recipientId ?? lastRecipient?.id ?? draft?.recipientId ??
      simulation?.recipientId ?? ready?.id ?? recipients[0]?.id;
    return {
      artistId,
      recordId: prospect.id,
      href: `/booking?tab=venues#prospect-${encodeURIComponent(prospect.id)}`,
      replyHref: reply ? `/booking?tab=replies#reply-${encodeURIComponent(reply.id)}` : null,
      approvalHref: pending ? `/approvals#approval-${encodeURIComponent(pending.approval.id)}` : null,
      recipientHref: recipientId ? `/booking?tab=campaigns#campaign-recipient-${encodeURIComponent(recipientId)}` : null,
      opportunityHref: opportunity ? `/booking?opportunity=${encodeURIComponent(opportunity.id)}#opportunity-${encodeURIComponent(opportunity.id)}` : null,
      venueId: prospect.venueId,
      name: prospect.name,
      city: prospect.city,
      region: prospect.region,
      mailbox,
      prospectStatus: prospect.status,
      hasReference: Boolean(outreachProfileLink(prospect.websiteUrl)),
      targetOn: bandCalendarDay(opportunity?.targetDate ?? null, zone),
      opportunityStage: stage,
      evidenceOn: bandInstantDay(reply?.receivedAt ?? evidenceTime ?? null, zone),
      blockedAttemptAt: blockedTime?.toISOString() ?? null,
      lastSentAt: lastSentAt?.toISOString() ?? null,
      lastSendKind: preferReport ? "manual_report" : providerSent ? "provider_send" : null,
      followUpDueOn: bandCalendarDay(followUpOn, zone),
      manualReportOn: bandInstantDay(manualOn, zone),
      providerSentOn: bandInstantDay(providerSent?.sentAt ?? null, zone),
      gmailDraftOn: bandInstantDay(draft?.createdAt ?? null, zone),
      preparedPitchOn: ready ? bandInstantDay(ready.updatedAt, zone) : null,
      pendingApprovalId: pending?.approval.id ?? null,
      pendingApprovalStatus: pending && OPEN_APPROVAL.has(pending.approval.status) ? pending.approval.status as "proposed" | "pending" | "approved" : null,
      replyOn: bandInstantDay(reply?.receivedAt ?? null, zone),
      replyReceivedAt: reply?.receivedAt.toISOString() ?? null,
      holdExpiresOn: bandCalendarDay(opportunity?.holdExpiresOn ?? null, zone),
      onHold: stage === "hold",
      confirmedBooking: stage === "confirmed" || recipients.some((row) => row.status === "booked") || eventConfirmed,
      optedOut: Boolean(mailbox && isBookingOptedOut(mailbox, optOuts)),
      doNotContact: Boolean(prospect.venue?.artistId === artistId && prospect.venue.doNotContact),
      contactChanged,
      crossBandOverlap: Boolean(currentMailbox && overlaps.has(currentMailbox)),
      deliveryUnconfirmed: Boolean(uncertainId),
      simulationOn: bandInstantDay(simulation?.sentAt ?? null, zone),
      originalMailboxRequired: Boolean(!preferReport && providerSent &&
        (!providerSent.mailboxId || providerSent.mailboxId !== selectedMailboxId)),
      sendFailed: Boolean(sendFailed),
      campaignClosed: recipients.length > 0 && recipients.every((row) => row.campaign.status === "closed"),
      followUpsComplete: recipients.some((row) => row.followUpCount >= BOOKING_MAX_FOLLOW_UPS)
    };
  }

  private mailbox(artistId: string, prospect: { contact: { artistId: string; email: string | null } | null; campaignRecipients: { contact: { artistId: string; email: string | null } | null }[] }) {
    const contact = prospect.contact?.artistId === artistId ? prospect.contact : prospect.campaignRecipients.find((row) => row.contact?.artistId === artistId)?.contact;
    const email = contact?.email?.trim() ?? "";
    return email || null;
  }
}

type ProspectRow = {
  id: string;
  websiteUrl: string | null;
  artistId: string;
  name: string;
  city: string;
  region: string | null;
  status: "discovered" | "qualified" | "converted" | "disqualified";
  venueId: string | null;
  updatedAt: Date;
  venue: { artistId: string; doNotContact: boolean } | null;
  contact: { artistId: string; email: string | null } | null;
  opportunity: OpportunityRow | null;
  campaignRecipients: {
    id: string;
    status: string;
    followUpDueAt: Date | null;
    followUpCount: number;
    manualSendReportedAt: Date | null;
    updatedAt: Date;
    contact: { artistId: string; email: string | null } | null;
    opportunity: OpportunityRow | null;
    campaign: { id: string; artistId: string; status: string; marketSprintId: string | null };
    replies: { id: string; receivedAt: Date }[];
    deliveries: {
      status: string;
      providerMessageId: string | null;
      sentAt: Date | null;
      attemptedAt: Date | null;
      createdAt: Date;
      approval: { id: string; artistId: string; status: string; actionType: string; payload: unknown; executionAttemptedAt: Date | null };
    }[];
  }[];
};

type OpportunityRow = {
  id: string;
  artistId: string;
  stage: string;
  targetDate: Date | null;
  holdExpiresOn: Date | null;
  event: { artistId: string; status: string } | null;
};
