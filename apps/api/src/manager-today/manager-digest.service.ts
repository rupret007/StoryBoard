import { DailyAiLimitError, reserveAiUsage } from "../common/artist-ai-usage";
import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  ApprovalStatus,
  ArtistMembershipRole,
  BandEventStatus,
  BandEventType,
  BookingCampaignDeliveryStatus,
  BookingCampaignRecipientStatus,
  BookingStage,
  DealStatus,
  SettlementStatus,
  TaskStatus,
  TodayFeedbackState
} from "../generated/prisma/enums";
import { configuredManagerModel, openAiSdkOptions } from "../integrations/openai-sdk";
import {
  bandToday,
  cadenceExhaustedWithoutReply,
  capWeeklyReportList,
  combineWeeklyReports,
  emptyWeeklyReportCounts,
  formatMinorAmount,
  formatWeeklyReportEmail,
  formatWeeklyReportParagraph,
  holdState,
  isValidIanaTimeZone,
  normalizeWeeklyReplyIntent,
  opsWorkspaceHref,
  parkVenueSuggestion,
  pickWeeklyNeedsYou,
  weeklyAdvanceGaps,
  weeklyAdvanceHref,
  weeklyReportSourceKey,
  weeklyReportWindow,
  WEEKLY_REPORT_LIST_LIMIT,
  WEEKLY_REPORT_REPLY_INTENTS,
  WEEKLY_REPORT_VERSION,
  type CombinedWeeklyReport,
  type WeeklyManagerReport,
  type WeeklyReportLink
} from "@storyboard/shared";
import { ApprovalsService } from "../approvals/approvals.service";
import type { Prisma } from "../generated/prisma/client";
import { approvalsReadableBy } from "../operational-intelligence/approval-attention";
import { PrismaService } from "../prisma/prisma.service";
import { ManagerTodayService } from "./manager-today.service";

const DAY_MS = 86_400_000;
const zoneOr = (zone: string | null | undefined, fallback: string) => (zone && isValidIanaTimeZone(zone) ? zone.trim() : fallback);

type DigestViewer = { operatorId: string; role: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFollowUpPayload(payload: unknown): boolean {
  return isRecord(payload) && isRecord(payload.followUp);
}

function dateLabel(value: Date | null | undefined, zone: string): string | undefined {
  if (!value) return undefined;
  return bandToday(value, zone);
}

function reportLink(id: string, title: string, href: string, detail?: string | null): WeeklyReportLink {
  const link: WeeklyReportLink = { id, title, href };
  if (detail) link.detail = detail;
  return link;
}

/**
 * The daily digest, in the app only, plus a weekly manager report built from
 * this band's records. The GET is read-only. An owner can prepare an email
 * draft as a pending approval; nothing is sent from here.
 */
@Injectable()
export class ManagerDigestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly today: ManagerTodayService,
    @Optional() private readonly approvals?: ApprovalsService,
    @Optional() private readonly config?: ConfigService
  ) {}

  async digest(artistId: string, now = new Date(), viewer?: DigestViewer) {
    const db = this.prisma.client;
    const [list, settings, shows, tasks, doneItems, comingBack, weekly] = await Promise.all([
      this.today.today(artistId, now, viewer?.operatorId),
      db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true, aiEnabled: true } }),
      db.bandEvent.findMany({
        where: { artistId, status: { not: BandEventStatus.cancelled }, startsAt: { gte: now, lt: new Date(now.getTime() + 7 * DAY_MS) } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        take: 10,
        select: { id: true, title: true, startsAt: true, timezone: true, venue: { select: { name: true } } }
      }),
      db.task.findMany({
        where: { artistId, status: { not: TaskStatus.done }, dueAt: { not: null, lt: new Date(now.getTime() + 3 * DAY_MS) } },
        orderBy: [{ dueAt: "asc" }, { id: "asc" }],
        take: 50,
        select: { id: true, title: true, dueAt: true }
      }),
      db.managerTodayFeedback.findMany({
        where: { artistId, state: TodayFeedbackState.done, updatedAt: { gte: new Date(now.getTime() - DAY_MS) } },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take: 10,
        select: { title: true }
      }),
      db.managerTodayFeedback.findMany({
        where: { artistId, state: TodayFeedbackState.snoozed, hideUntil: { gt: now, lte: new Date(now.getTime() + DAY_MS) } },
        orderBy: [{ hideUntil: "asc" }, { id: "asc" }],
        take: 10,
        select: { title: true, hideUntil: true }
      }),
      this.weekly(artistId, now, {
        canEmailDraft: viewer?.role === ArtistMembershipRole.owner,
        role: viewer?.role
      })
    ]);
    const zone = zoneOr(settings?.timezone, "UTC");
    const date = bandToday(now, zone);
    const tomorrow = bandToday(new Date(now.getTime() + DAY_MS), zone);
    const due = tasks
      .map((task) => ({ id: task.id, title: task.title, dueOn: bandToday(task.dueAt!, zone) }))
      .filter((task) => task.dueOn <= tomorrow);
    weekly.needsYou = pickWeeklyNeedsYou(list.items);
    weekly.summary = await this.summarize(artistId, weekly, settings?.aiEnabled ?? false);
    const combined = viewer?.role === ArtistMembershipRole.owner && viewer.operatorId
      ? await this.combinedForOwner(artistId, viewer.operatorId, now, weekly)
      : null;
    return {
      date,
      zone,
      generatedAt: now.toISOString(),
      delivery: "in_app_only" as const,
      needsYou: { items: list.items, hiddenCount: list.hiddenCount },
      hiddenByYou: list.hidden,
      showsThisWeek: shows.map((show) => ({
        id: show.id, title: show.title, venueName: show.venue?.name ?? null,
        on: bandToday(show.startsAt!, zoneOr(show.timezone, zone))
      })),
      tasksDue: due.slice(0, 10).map((task) => ({ ...task, overdue: task.dueOn < date })),
      tasksDueMore: Math.max(0, due.length - 10),
      finishedToday: doneItems.map((item) => item.title),
      comingBack: comingBack.map((item) => ({ title: item.title, until: item.hideUntil!.toISOString() })),
      weekly,
      combined
    };
  }

  async weekly(
    artistId: string,
    now = new Date(),
    options: { canEmailDraft?: boolean; role?: string | undefined; todayItems?: WeeklyManagerReport["needsYou"] } = {}
  ): Promise<WeeklyManagerReport> {
    const db = this.prisma.client;
    const [artist, settings] = await Promise.all([
      db.artist.findUniqueOrThrow({ where: { id: artistId }, select: { id: true, name: true } }),
      db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } })
    ]);
    const zone = zoneOr(settings?.timezone, "UTC");
    const { weekStart, weekEnd, since, until, upcomingUntil } = weeklyReportWindow(now, zone);
    const duringWeek = { gte: since, lt: until };
    const waitingWhere = {
      artistId, ...approvalsReadableBy(options.role), status: { in: [ApprovalStatus.proposed, ApprovalStatus.pending] }
    } satisfies Prisma.ApprovalRequestWhereInput;
    const counts = emptyWeeklyReportCounts();
    const recipientScope = { campaign: { artistId }, prospect: { artistId } };
    const pitchesWhere = {
      artistId, status: BookingCampaignDeliveryStatus.sent, sentAt: duringWeek,
      approval: { artistId }, recipient: recipientScope
    } satisfies Prisma.BookingCampaignDeliveryWhereInput;
    const repliesWhere = { artistId, receivedAt: duringWeek, recipient: recipientScope };
    const settlementsWhere = {
      artistId, status: SettlementStatus.finalized, finalizedAt: duringWeek, event: { artistId }
    } satisfies Prisma.SettlementWhereInput;
    const confirmedWhere = {
      artistId,
      type: BandEventType.gig,
      status: { in: [BandEventStatus.confirmed, BandEventStatus.completed] },
      updatedAt: duringWeek
    } satisfies Prisma.BandEventWhereInput;
    const acceptedDealsWhere = {
      artistId,
      status: DealStatus.accepted,
      OR: [{ acceptedAt: duringWeek }, { acceptedAt: null, updatedAt: duringWeek }]
    } satisfies Prisma.DealOfferWhereInput;
    const unpaidWhere = {
      paidAt: null, amountMinor: { gt: 0 }, bandMember: { artistId },
      settlement: { artistId, status: SettlementStatus.finalized, event: { artistId } }
    } satisfies Prisma.MemberSplitWhereInput;

    const [
      pitches,
      replies,
      holdPlacedAudits,
      holdRows,
      offerRows,
      confirmedRows,
      followUpApprovals,
      waitingApprovals,
      upcomingShows,
      acceptedDeals,
      finalizedSettlements,
      unpaidShares,
      exhaustedRecipients
    ] = await Promise.all([
      db.bookingCampaignDelivery.findMany({
        where: pitchesWhere,
        orderBy: [{ sentAt: "desc" }, { id: "asc" }],
        take: WEEKLY_REPORT_LIST_LIMIT,
        select: {
          id: true,
          sentAt: true,
          recipient: { select: { prospect: { select: { name: true } } } }
        }
      }),
      db.bookingReply.findMany({
        where: repliesWhere,
        orderBy: [{ receivedAt: "desc" }, { id: "asc" }],
        take: 100,
        select: {
          id: true,
          intent: true,
          receivedAt: true,
          recipient: { select: { prospect: { select: { name: true } } } }
        }
      }),
      db.auditEvent.findMany({
        where: { artistId, action: "booking.hold_placed", createdAt: duringWeek },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: 40,
        select: { aggregateId: true, createdAt: true }
      }),
      db.bookingOpportunity.findMany({
        where: { artistId, stage: BookingStage.hold },
        orderBy: [{ holdExpiresOn: { sort: "asc", nulls: "last" } }, { id: "asc" }],
        take: 40,
        select: { id: true, title: true, holdExpiresOn: true, venue: { where: { artistId }, select: { name: true } } }
      }),
      db.bookingOpportunity.findMany({
        where: { artistId, stage: BookingStage.offer },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take: WEEKLY_REPORT_LIST_LIMIT,
        select: { id: true, title: true, venue: { where: { artistId }, select: { name: true } } }
      }),
      db.bandEvent.findMany({
        where: confirmedWhere,
        orderBy: [{ startsAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
        take: WEEKLY_REPORT_LIST_LIMIT,
        select: { id: true, title: true, startsAt: true, venue: { where: { artistId }, select: { name: true } } }
      }),
      db.approvalRequest.findMany({
        where: {
          artistId,
          createdAt: duringWeek,
          actionType: { in: ["outbound_email_batch", "outbound_email_send_batch"] }
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: 40,
        select: { id: true, title: true, payload: true, createdAt: true }
      }),
      db.approvalRequest.findMany({
        where: waitingWhere,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: WEEKLY_REPORT_LIST_LIMIT,
        select: { id: true, title: true }
      }),
      db.bandEvent.findMany({
        where: {
          artistId,
          type: BandEventType.gig,
          status: { not: BandEventStatus.cancelled },
          startsAt: { gte: now, lt: upcomingUntil }
        },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        take: 20,
        select: {
          id: true,
          title: true,
          address: true,
          loadInAt: true,
          setAt: true,
          contact: { where: { artistId }, select: { id: true } },
          venue: { where: { artistId }, select: { name: true } },
          advancePacket: { where: { artistId }, select: { status: true } },
          tasks: { where: { artistId }, select: { status: true, ownerLabel: true, title: true } }
        }
      }),
      db.dealOffer.findMany({
        where: acceptedDealsWhere,
        orderBy: [{ acceptedAt: "desc" }, { id: "asc" }],
        take: WEEKLY_REPORT_LIST_LIMIT,
        select: {
          id: true, title: true, offerAmountMinor: true, currency: true,
          event: { where: { artistId }, select: { id: true } }
        }
      }),
      db.settlement.findMany({
        where: settlementsWhere,
        orderBy: [{ finalizedAt: "desc" }, { id: "asc" }],
        take: WEEKLY_REPORT_LIST_LIMIT,
        select: { id: true, netMinor: true, currency: true, event: { select: { id: true, title: true } } }
      }),
      db.memberSplit.findMany({
        where: unpaidWhere,
        orderBy: [{ id: "asc" }],
        take: 20,
        select: {
          id: true,
          amountMinor: true,
          bandMember: { select: { name: true } },
          settlement: { select: { currency: true, event: { select: { id: true, title: true } } } }
        }
      }),
      db.bookingCampaignRecipient.findMany({
        where: {
          ...recipientScope,
          status: { in: [BookingCampaignRecipientStatus.sent, BookingCampaignRecipientStatus.drafted] },
          followUpCount: { gte: 2 },
          replies: { none: { artistId } }
        },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take: 40,
        select: {
          status: true,
          followUpCount: true,
          followUpDueAt: true,
          contact: { where: { artistId }, select: { email: true } },
          opportunity: { where: { artistId }, select: { stage: true } },
          prospect: { select: { name: true, venue: { where: { artistId }, select: { id: true, programmingMonths: true } } } }
        }
      })
    ]);

    const pitchLinks: WeeklyReportLink[] = pitches.map((row) =>
      reportLink(row.id, row.recipient.prospect.name, "/booking-campaigns", row.sentAt ? dateLabel(row.sentAt, zone) : null)
    );
    counts.pitchesSent = pitchLinks.length < WEEKLY_REPORT_LIST_LIMIT
      ? pitchLinks.length
      : await db.bookingCampaignDelivery.count({ where: pitchesWhere });

    for (const intent of WEEKLY_REPORT_REPLY_INTENTS) counts.replies[intent] = 0;
    for (const reply of replies) {
      counts.replies[normalizeWeeklyReplyIntent(reply.intent)] += 1;
    }
    if (replies.length === 100) {
      const grouped = await db.bookingReply.groupBy({
        by: ["intent"],
        where: repliesWhere,
        _count: { _all: true }
      });
      for (const intent of WEEKLY_REPORT_REPLY_INTENTS) counts.replies[intent] = 0;
      for (const row of grouped) {
        counts.replies[normalizeWeeklyReplyIntent(row.intent)] += row._count._all;
      }
    }
    const replyLinks: WeeklyReportLink[] = capWeeklyReportList(replies).map((row) =>
      reportLink(row.id, row.recipient.prospect.name, "/booking-inbox", normalizeWeeklyReplyIntent(row.intent).replaceAll("_", " "))
    );

    const placedIds = [...new Set(holdPlacedAudits.map((row) => row.aggregateId))];
    const placedOpps = placedIds.length
      ? await db.bookingOpportunity.findMany({
        where: { artistId, id: { in: placedIds } },
        select: { id: true, title: true, venue: { where: { artistId }, select: { name: true } } }
      })
      : [];
    const placedById = new Map(placedOpps.map((row) => [row.id, row]));
    const holdPlacedLinks: WeeklyReportLink[] = capWeeklyReportList(holdPlacedAudits)
      .map((row) => {
        const opportunity = placedById.get(row.aggregateId);
        if (!opportunity) return null;
        return reportLink(opportunity.id, opportunity.title, "/booking", opportunity.venue?.name ?? dateLabel(row.createdAt, zone));
      })
      .filter((row): row is WeeklyReportLink => row !== null);
    counts.holdsPlaced = holdPlacedAudits.length;

    const expiring: WeeklyReportLink[] = [];
    const lapsed: WeeklyReportLink[] = [];
    for (const hold of holdRows) {
      const expiresOn = hold.holdExpiresOn ? hold.holdExpiresOn.toISOString().slice(0, 10) : null;
      const state = holdState(expiresOn, weekEnd);
      const link = reportLink(hold.id, hold.title, "/booking", hold.venue?.name ?? (expiresOn ? `Last day ${expiresOn}` : "No last day"));
      if (state === "expired") lapsed.push(link);
      else if (state === "expiring") expiring.push(link);
    }
    counts.holdsExpiring = expiring.length;
    counts.holdsLapsed = lapsed.length;

    const offerLinks: WeeklyReportLink[] = offerRows.map((row) =>
      reportLink(row.id, row.title, "/booking", row.venue?.name)
    );
    counts.offers = offerLinks.length < WEEKLY_REPORT_LIST_LIMIT
      ? offerLinks.length
      : await db.bookingOpportunity.count({ where: { artistId, stage: BookingStage.offer } });

    const confirmedLinks: WeeklyReportLink[] = confirmedRows.map((row) =>
      reportLink(
        row.id,
        row.title,
        weeklyAdvanceHref(row.id),
        [row.venue?.name, row.startsAt ? dateLabel(row.startsAt, zone) : null].filter(Boolean).join(" · ")
      )
    );
    counts.confirmedShows = confirmedLinks.length < WEEKLY_REPORT_LIST_LIMIT
      ? confirmedLinks.length
      : await db.bandEvent.count({ where: confirmedWhere });

    const followUpRows = followUpApprovals.filter((row) => isFollowUpPayload(row.payload));
    const followUpLinks: WeeklyReportLink[] = capWeeklyReportList(followUpRows).map((row) =>
      reportLink(row.id, row.title, "/approvals", dateLabel(row.createdAt, zone))
    );
    counts.followUpsPrepared = followUpRows.length;

    const waitingLinks: WeeklyReportLink[] = waitingApprovals.map((row) => ({
      id: row.id,
      title: row.title,
      href: "/approvals"
    }));
    counts.approvalsWaiting = waitingLinks.length < WEEKLY_REPORT_LIST_LIMIT
      ? waitingLinks.length
      : await db.approvalRequest.count({ where: waitingWhere });

    const upcomingAdvance: WeeklyReportLink[] = [];
    for (const show of upcomingShows) {
      const advanceTasks = show.tasks.filter((task) => task.ownerLabel === "Show advance" || /confirm|readiness/i.test(task.title));
      const gaps = weeklyAdvanceGaps({
        id: show.id,
        title: show.title,
        address: show.address,
        loadInAt: show.loadInAt,
        setAt: show.setAt,
        contactId: show.contact?.id ?? null,
        venueName: show.venue?.name ?? null,
        advancePacketStatus: show.advancePacket?.status ?? null,
        advanceTaskCount: advanceTasks.length,
        openAdvanceTaskCount: advanceTasks.filter((task) => task.status !== TaskStatus.done).length
      });
      if (!gaps.length) continue;
      upcomingAdvance.push(reportLink(show.id, show.title, weeklyAdvanceHref(show.id), gaps.slice(0, 3).join("; ")));
    }

    const dealLinks: WeeklyReportLink[] = acceptedDeals.map((row) =>
      reportLink(
        row.id,
        row.title,
        row.event ? opsWorkspaceHref({ tab: "deals", eventId: row.event.id, focus: "money" }) : "/operations?tab=deals",
        row.offerAmountMinor != null ? formatMinorAmount(row.offerAmountMinor, row.currency) : null
      )
    );
    counts.dealsAccepted = dealLinks.length < WEEKLY_REPORT_LIST_LIMIT
      ? dealLinks.length
      : await db.dealOffer.count({ where: acceptedDealsWhere });

    const settlementLinks: WeeklyReportLink[] = finalizedSettlements.map((row) =>
      reportLink(row.id, row.event.title, opsWorkspaceHref({ tab: "deals", eventId: row.event.id, focus: "money" }), formatMinorAmount(row.netMinor, row.currency))
    );
    counts.settlementsFinalized = settlementLinks.length < WEEKLY_REPORT_LIST_LIMIT
      ? settlementLinks.length
      : await db.settlement.count({ where: settlementsWhere });

    const unpaidLinks: WeeklyReportLink[] = capWeeklyReportList(unpaidShares).map((row) =>
      reportLink(
        row.id,
        `${row.bandMember.name} · ${row.settlement.event.title}`,
        opsWorkspaceHref({ tab: "deals", eventId: row.settlement.event.id, focus: "money" }),
        formatMinorAmount(row.amountMinor, row.settlement.currency)
      )
    );
    counts.unpaidMemberShares = unpaidShares.length < 20
      ? unpaidShares.length
      : await db.memberSplit.count({ where: unpaidWhere });

    const stopDoing = exhaustedRecipients
      .filter((row) => cadenceExhaustedWithoutReply({
        status: row.status,
        followUpCount: row.followUpCount,
        followUpDueAt: row.followUpDueAt,
        contactEmail: row.contact?.email ?? null,
        optedOut: false,
        pendingFollowUpApproval: false,
        unconfirmedFollowUp: false,
        opportunityStage: row.opportunity?.stage ?? null
      }))
      .map((row) => parkVenueSuggestion({
        venueId: row.prospect.venue?.id ?? null,
        venueName: row.prospect.name,
        programmingMonths: row.prospect.venue?.programmingMonths ?? [],
        now,
        zone
      }));

    const needsYou = options.todayItems ?? [];
    const report: WeeklyManagerReport = {
      version: WEEKLY_REPORT_VERSION,
      artistId: artist.id,
      artistName: artist.name,
      weekStart,
      weekEnd,
      zone,
      generatedAt: now.toISOString(),
      summary: formatWeeklyReportParagraph({
        artistName: artist.name,
        counts,
        needsYou,
        stopDoing,
        upcomingAdvance: upcomingAdvance.length
      }),
      summarySource: "deterministic",
      counts,
      lists: {
        pitchesSent: pitchLinks,
        replies: replyLinks,
        holdsPlaced: holdPlacedLinks,
        holdsExpiring: capWeeklyReportList(expiring),
        holdsLapsed: capWeeklyReportList(lapsed),
        offers: offerLinks,
        confirmedShows: confirmedLinks,
        followUpsPrepared: followUpLinks,
        approvalsWaiting: waitingLinks,
        upcomingAdvance: capWeeklyReportList(upcomingAdvance),
        dealsAccepted: dealLinks,
        settlementsFinalized: settlementLinks,
        unpaidMemberShares: unpaidLinks
      },
      needsYou,
      stopDoing: capWeeklyReportList(stopDoing),
      canEmailDraft: options.canEmailDraft === true
    };
    return report;
  }

  async prepareEmailDraft(
    artistId: string,
    actor: { operatorId: string; email: string },
    scope: "band" | "combined" = "band",
    now = new Date()
  ) {
    if (!this.approvals) throw new BadRequestException("Approvals are not available.");
    if (scope === "combined") {
      throw new BadRequestException("The combined report is available in Digest. Choose one band to prepare an email draft.");
    }
    const list = await this.today.today(artistId, now, actor.operatorId);
    const report = await this.weekly(artistId, now, { todayItems: pickWeeklyNeedsYou(list.items) });
    const { subject, body } = formatWeeklyReportEmail(report);
    const sourceKey = `${weeklyReportSourceKey(report.weekStart)}:${actor.operatorId}`;
    const existing = await this.prisma.client.approvalRequest.findUnique({
      where: { artistId_sourceKey: { artistId, sourceKey } },
      select: { id: true, status: true, actionType: true }
    });
    if (existing) {
      return {
        approvalId: existing.id,
        created: false,
        href: "/approvals",
        actionType: existing.actionType,
        message: "This week's report draft is already in Approvals. Nothing was sent."
      };
    }
    const to = actor.email.trim();
    if (!to) throw new BadRequestException("Your account has no email address to draft to.");
    const approval = await this.approvals.create(artistId, {
      title: subject,
      actionType: "outbound_email_batch",
      payload: { drafts: [{ message: { to, subject, body } }] },
      sourceKey,
      proposedBy: actor.email,
      status: ApprovalStatus.pending,
      actorOperatorId: actor.operatorId
    });
    return {
      approvalId: approval.id,
      created: true,
      href: "/approvals",
      actionType: approval.actionType,
      message: "Prepared an email draft in Approvals. Review it there; nothing was sent."
    };
  }

  private async combinedForOwner(
    artistId: string,
    operatorId: string,
    now: Date,
    current: WeeklyManagerReport
  ): Promise<CombinedWeeklyReport | null> {
    const owned = await this.prisma.client.artistMembership.findMany({
      where: { operatorId, role: ArtistMembershipRole.owner },
      select: { artistId: true },
      orderBy: { artistId: "asc" }
    });
    const otherIds = owned.map((row) => row.artistId).filter((id) => id !== artistId);
    if (!otherIds.length) return null;
    const others = await Promise.all(otherIds.map(async (id) => {
      const [report, list] = await Promise.all([this.weekly(id, now, { canEmailDraft: false }), this.today.today(id, now, operatorId)]);
      report.needsYou = pickWeeklyNeedsYou(list.items, report.artistName);
      report.summary = formatWeeklyReportParagraph({
        artistName: report.artistName,
        counts: report.counts,
        needsYou: report.needsYou,
        stopDoing: report.stopDoing,
        upcomingAdvance: report.lists.upcomingAdvance.length
      });
      return report;
    }));
    return combineWeeklyReports([current, ...others], now);
  }

  private async summarize(artistId: string, report: WeeklyManagerReport, aiEnabled: boolean): Promise<string> {
    const fallback = formatWeeklyReportParagraph({
      artistName: report.artistName,
      counts: report.counts,
      needsYou: report.needsYou,
      stopDoing: report.stopDoing,
      upcomingAdvance: report.lists.upcomingAdvance.length
    });
    const config = this.config;
    if (!aiEnabled || !config || !config.get<boolean>("OPENAI_ENABLED")) {
      report.summarySource = "deterministic";
      return fallback;
    }
    let clientOptions: ReturnType<typeof openAiSdkOptions>;
    try {
      clientOptions = openAiSdkOptions(config, { maxRetries: 0 });
    } catch {
      report.summarySource = "deterministic";
      return fallback;
    }
    const record = await reserveAiUsage(this.prisma, config, artistId, "manager");
    try {
      const OpenAI = (await import("openai")).default;
      const client = new OpenAI(clientOptions);
      const model = configuredManagerModel(config);
      const response = await client.responses.create({
        model,
        store: false,
        max_output_tokens: 180,
        instructions: "Write one short paragraph restating only the supplied BandDuder counts. Do not invent work, names, venues, money, or advice. Do not mention AI.",
        input: JSON.stringify({
          counts: report.counts,
          needsYou: report.needsYou.length,
          stopDoing: report.stopDoing.length,
          upcomingAdvance: report.lists.upcomingAdvance.length
        })
      });
      await record(response.usage);
      const text = response.output_text?.trim() ?? "";
      if (text && text.length <= 700) {
        report.summarySource = "manager_ai";
        return text;
      }
    } catch (error) {
      if (error instanceof DailyAiLimitError) throw error;
      /* keep the numbers-only paragraph */
    }
    report.summarySource = "deterministic";
    return fallback;
  }
}
