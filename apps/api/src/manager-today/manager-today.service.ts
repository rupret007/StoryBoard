import { BadRequestException, Injectable } from "@nestjs/common";
import {
  MANAGER_TODAY_HOLD_WINDOW_DAYS,
  MANAGER_TODAY_LIMIT,
  MANAGER_TODAY_STALLED_DAYS,
  applyTodayFeedback,
  bandAddDays,
  bandCalendarDay,
  bandInstantDay,
  bandTimeZone,
  bandToday,
  buildReplyTriage,
  holdNextStep,
  holdState,
  OPEN_DEAL_STATUSES,
  SHOW_PROMOTION_TASK_PREFIX,
  rankManagerToday,
  SETTLE_PROMPT_AFTER_HOURS,
  SETTLE_PROMPT_WINDOW_DAYS,
  settlePromptCandidate,
  moneyOverdueCandidates,
  type ManagerTodayCandidate,
  type ManagerTodayList,
  type ManagerTodayPrepareInput,
  type TodayHiddenItem
} from "@storyboard/shared";
import {
  ApprovalStatus,
  BookingCampaignRecipientStatus,
  BookingCampaignStatus,
  BandEventStatus,
  BandEventType,
  BookingStage,
  DealStatus,
  SettlementStatus,
  TaskStatus
} from "../generated/prisma/enums";
import { BookingCampaignsService } from "../booking/booking-campaigns.service";
import { bookingProfileReadiness } from "../booking/booking-profiles.service";
import { BookingFollowUpsService } from "../booking/booking-follow-ups.service";
import { BookingNextActionsService, movesByOpportunity } from "../booking/booking-next-actions.service";
import { OutcomeLearningService } from "../booking/outcome-learning.service";
import { ReplyTriageService } from "../booking/reply-triage.service";
import { OperationsService } from "../operations/operations.service";
import { moneyOverdueRows } from "../operations/show-money-data";
import { MANAGER_TODAY_ADVANCE_DAYS, todayAdvanceCandidates, todayPromotionCandidates } from "./manager-today-show-work";
import { OperationalIntelligenceService, type ApprovalAttention } from "../operational-intelligence/operational-intelligence.service";
import { PrismaService } from "../prisma/prisma.service";

const DAY_MS = 86_400_000;
/** One approval batch per campaign holds at most this many recipients. */
const CAMPAIGN_BATCH_LIMIT = 25;
/** Per-kind caps keep one busy area from crowding out everything else. */
const PER_KIND = 3;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const daysBetween = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / DAY_MS));
const holdDateLabel = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

export type ManagerTodayResponse = ManagerTodayList & { hidden: TodayHiddenItem[]; generatedAt: string };

export type ManagerTodayPrepareResult = {
  type: ManagerTodayPrepareInput["type"];
  prepared: number;
  approvalIds: string[];
  message: string;
};

@Injectable()
export class ManagerTodayService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly intelligence: OperationalIntelligenceService,
    private readonly followUps: BookingFollowUpsService,
    private readonly campaigns: BookingCampaignsService,
    private readonly nextActions: BookingNextActionsService,
    private readonly replyTriage: ReplyTriageService,
    private readonly operations: OperationsService
  ) {}

  /**
   * Read-only. Builds candidates from records the band already has, leaves out
   * what a person marked done, snoozed or never-suggest (listed back as
   * `hidden`), then ranks and caps the rest.
   */
  async today(artistId: string, now = new Date(), operatorId?: string, approvalAttention?: Promise<ApprovalAttention>): Promise<ManagerTodayResponse> {
    const [candidates, records] = await Promise.all([
      this.candidates(artistId, now, operatorId, approvalAttention),
      this.prisma.client.managerTodayFeedback.findMany({
        where: { artistId },
        select: { itemKey: true, state: true, title: true, hideUntil: true }
      })
    ]);
    const { visible, hidden } = applyTodayFeedback(
      candidates,
      records.map((record) => ({ itemKey: record.itemKey, state: record.state, title: record.title, hideUntil: record.hideUntil?.toISOString() ?? null })),
      now
    );
    return { ...rankManagerToday(visible, MANAGER_TODAY_LIMIT), hidden, generatedAt: now.toISOString() };
  }

  /**
   * The "What's working" snapshot for Today: how far this band's past pitches
   * got, with counts and 95% ranges. Read-only insight; it adds no Today item,
   * prepares nothing and never sends. Kept apart from `today()` so the card can
   * be fetched for the active band explicitly.
   */
  whatsWorking(artistId: string, now = new Date()) {
    return new OutcomeLearningService(this.prisma).whatsWorking(artistId, now);
  }

  /** Every candidate for Today before feedback and the cap. */
  async candidates(artistId: string, now = new Date(), operatorId?: string, approvalAttention?: Promise<ApprovalAttention>): Promise<ManagerTodayCandidate[]> {
    const db = this.prisma.client;
    const stalledBefore = new Date(now.getTime() - MANAGER_TODAY_STALLED_DAYS * DAY_MS);
    const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    const zone = bandTimeZone(settings?.timezone);
    const today = bandToday(now, zone);
    const localDay = (value: Date) => bandCalendarDay(value, zone) ?? today;
    // One read of Offer Check: Today's offer items and Next on each booking show the same move.
    const offerViews = await this.nextActions.offerViews(artistId, now);
    const dealMoves = new Map(offerViews.flatMap((view) => (view.source === "deal" && view.move ? [[view.id, view.move] as const] : [])));
    const bookingMoves = movesByOpportunity(offerViews);
    const calendarStart = new Date(`${today}T00:00:00Z`);
    const holdWindow = { gte: calendarStart, lte: new Date(+calendarStart + MANAGER_TODAY_HOLD_WINDOW_DAYS * DAY_MS) };
    const [attention, replyItems, pendingApproval, offers, deals, holds, readyCampaigns, overdueTasks, stalled, followUps, shows, nextActions, advance, promotion, bookingProfile] =
      await Promise.all([
        approvalAttention ?? this.intelligence.getApprovalAttention(artistId, { operatorId }),
        this.replyTriage.items(artistId),
        db.approvalRequest.findFirst({
          where: { artistId, actionType: { not: "social_post_batch" }, status: { in: [ApprovalStatus.pending, ApprovalStatus.proposed] } },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          select: { id: true }
        }),
        db.bookingOpportunity.findMany({
          where: {
            artistId,
            stage: BookingStage.offer,
            deals: { none: { artistId, status: { in: [...OPEN_DEAL_STATUSES, DealStatus.accepted, DealStatus.completed] } } }
          },
          select: { id: true, title: true, updatedAt: true, venue: { where: { artistId }, select: { name: true } } },
          orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
          take: PER_KIND
        }),
        db.dealOffer.findMany({
          where: { artistId, status: { in: [...OPEN_DEAL_STATUSES] } },
          select: { id: true, title: true, expiresAt: true, updatedAt: true },
          orderBy: [{ expiresAt: { sort: "asc", nulls: "last" } }, { updatedAt: "asc" }, { id: "asc" }],
          take: PER_KIND
        }),
        db.bookingOpportunity.findMany({
          where: {
            artistId,
            stage: BookingStage.hold,
            OR: [{ holdExpiresOn: { gte: new Date(+calendarStart - 7 * DAY_MS), lte: holdWindow.lte } }, { holdExpiresOn: null, targetDate: holdWindow }]
          },
          select: { id: true, title: true, targetDate: true, holdExpiresOn: true, venue: { where: { artistId }, select: { name: true } } },
          orderBy: [{ holdExpiresOn: { sort: "asc", nulls: "last" } }, { targetDate: "asc" }, { id: "asc" }],
          take: PER_KIND
        }),
        db.bookingCampaign.findMany({
          where: {
            artistId,
            status: BookingCampaignStatus.draft,
            approvalRequestId: null,
            recipients: { some: { status: BookingCampaignRecipientStatus.ready } }
          },
          select: {
            id: true,
            name: true,
            deliveryMode: true,
            _count: { select: { recipients: { where: { status: BookingCampaignRecipientStatus.ready } } } }
          },
          orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
          take: PER_KIND
        }),
        db.task.findMany({
          // Campaign follow-up tasks are covered by the follow-up item below.
          where: {
            artistId, status: { not: TaskStatus.done }, dueAt: { lt: calendarStart }, bookingCampaignFollowUpFor: null,
            OR: [{ sourceKey: null }, { NOT: { sourceKey: { startsWith: SHOW_PROMOTION_TASK_PREFIX } } }]
          },
          select: { dueAt: true },
          orderBy: { dueAt: "asc" }
        }),
        db.bookingOpportunity.count({
          where: { artistId, stage: { in: [BookingStage.outreach, BookingStage.conversation] }, updatedAt: { lt: stalledBefore } }
        }),
        this.followUps.list(artistId, now, operatorId),
        // Recent gigs that still need the night recorded, a settlement, or finalizing.
        db.bandEvent.findMany({
          where: {
            artistId,
            type: BandEventType.gig,
            status: { in: [BandEventStatus.confirmed, BandEventStatus.completed] },
            startsAt: { gte: new Date(now.getTime() - SETTLE_PROMPT_WINDOW_DAYS * DAY_MS), lte: new Date(now.getTime() - SETTLE_PROMPT_AFTER_HOURS * 3_600_000) },
            OR: [{ settlement: null }, { settlement: { is: { artistId, status: { in: [SettlementStatus.draft, SettlementStatus.ready] } } } }]
          },
          select: {
            id: true, title: true, status: true, startsAt: true, timezone: true, attendance: true, grossRevenueMinor: true, postShowNotes: true, relationshipOutcome: true,
            venue: { where: { artistId }, select: { name: true } },
            settlement: { select: { status: true } }
          },
          orderBy: [{ startsAt: "desc" }, { id: "asc" }],
          take: PER_KIND
        }),
        this.nextActions.list(artistId, now, offerViews),
        this.operations.eventReadinessList(artistId, MANAGER_TODAY_ADVANCE_DAYS, now, [BandEventStatus.confirmed]),
        todayPromotionCandidates(db, artistId, zone, now),
        db.artistBookingProfile.findUnique({
          where: { artistId },
          select: { homeCity: true, genres: true, targetCapacityMin: true, targetCapacityMax: true, bookingPitch: true }
        })
      ]);
    const profileReady = bookingProfileReadiness(bookingProfile).ready;

    const candidates: ManagerTodayCandidate[] = [...todayAdvanceCandidates(advance, zone, now), ...promotion];
    if (attention.needsReconciliation > 0) {
      candidates.push({
        kind: "reconcile_approvals",
        key: "reconcile_approvals",
        title: `Check ${plural(attention.needsReconciliation, "approval result")}`,
        detail: "Open Approvals to check what happened before preparing a new request.",
        href: "/approvals#needs-reconciliation",
        count: attention.needsReconciliation
      });
    }
    const campaignWork = replyItems.filter((item) => item.source === "campaign" && item.state === "needs_you");
    const agentWork = replyItems.filter((item) => item.source === "agent" && item.state === "needs_you");
    const offerReplies = campaignWork.filter((item) => item.category === "offer").length;
    const [campaignReply] = buildReplyTriage(campaignWork).needsYou;
    if (campaignReply) {
      candidates.push({
        kind: "venue_replies",
        key: "venue_replies",
        title: `Read ${plural(campaignWork.length, "venue reply", "venue replies")}`,
        detail: offerReplies > 0 ? `${plural(offerReplies, "looks", "look")} like an offer. ${campaignReply.nextStep}` : campaignReply.nextStep,
        href: campaignReply.href,
        count: campaignWork.length,
        urgency: offerReplies > 0 ? 9 : Math.min(campaignWork.length, 8)
      });
    }
    const [agentReply] = buildReplyTriage(agentWork).needsYou;
    if (agentReply) {
      candidates.push({
        kind: "agent_replies",
        key: "agent_replies",
        title: `Look at ${plural(agentWork.length, "booking agent reply", "booking agent replies")}`,
        detail: agentReply.nextStep,
        href: `/booking-inbox#triage-agent-${encodeURIComponent(agentReply.id)}`,
        count: agentWork.length
      });
    }
    if (attention.pendingDecision > 0) {
      candidates.push({
        kind: "approval_decisions",
        key: "approval_decisions",
        title: `Decide on ${plural(attention.pendingDecision, "approval")}`,
        detail: "Prepared work is waiting for a yes or no.",
        href: pendingApproval ? `/approvals#approval-${encodeURIComponent(pendingApproval.id)}` : "/approvals#pending-decisions",
        count: attention.pendingDecision
      });
    }
    if (attention.readyToExecute > 0) {
      candidates.push({
        kind: "ready_to_execute",
        key: "ready_to_execute",
        title: `Run ${plural(attention.readyToExecute, "approved action")}`,
        detail: "Approved, but nothing happens until someone runs it.",
        href: "/approvals#ready-to-execute",
        count: attention.readyToExecute
      });
    }
    for (const offer of offers) {
      const waiting = daysBetween(offer.updatedAt, now);
      const move = bookingMoves.get(offer.id);
      candidates.push({
        kind: "offer_waiting",
        key: `offer_waiting:${offer.id}`,
        title: `Answer the offer: ${offer.title}`,
        detail: `${offer.venue?.name ? `${offer.venue.name}. ` : ""}${move ? `${move.verdictLabel} offer. Next: ${move.label}. ` : ""}Waiting ${plural(waiting, "day")} for a decision.`,
        href: `/booking?opportunity=${encodeURIComponent(offer.id)}#opportunity-${encodeURIComponent(offer.id)}`,
        urgency: waiting
      });
    }
    for (const deal of deals) {
      const waiting = daysBetween(deal.updatedAt, now);
      const move = dealMoves.get(deal.id);
      candidates.push({
        kind: "offer_waiting",
        key: `offer_waiting:deal:${deal.id}`,
        title: move ? `${move.label} · ${deal.title}` : `Review offer · ${deal.title}`,
        detail: move ? `${move.verdictLabel} offer. ${move.reason}` : "Check the terms and choose whether to accept, counter, or pass.",
        href: `/booking-inbox#deal-${encodeURIComponent(deal.id)}`,
        ...(deal.expiresAt ? { dueOn: bandToday(deal.expiresAt, zone) } : {}),
        urgency: deal.expiresAt ? Math.max(waiting, 9 - daysBetween(now, deal.expiresAt)) : waiting
      });
    }
    const dueFollowUps = followUps.filter((row) => row.due);
    if (dueFollowUps.length > 0) {
      const lastNotes = dueFollowUps.filter((row) => row.step === 2).length;
      candidates.push({
        kind: "follow_ups_due",
        key: "follow_ups_due",
        title: `Follow up with ${plural(dueFollowUps.length, "venue")}`,
        detail: lastNotes > 0
          ? `${plural(lastNotes, "is a last note", "are last notes")}. Preparing puts them in Approvals; nothing sends.`
          : "No reply after the pitch. Preparing puts them in Approvals; nothing sends.",
        href: "/booking-campaigns#follow-ups-heading",
        ...(dueFollowUps[0]?.followUpDueAt ? { dueOn: dueFollowUps[0].followUpDueAt.slice(0, 10) } : {}),
        count: dueFollowUps.length,
        urgency: Math.min(dueFollowUps.length, 9),
        action: { type: "prepare_follow_ups", label: `Prepare ${plural(dueFollowUps.length, "follow-up")}` }
      });
    }
    for (const show of shows) {
      const candidate = settlePromptCandidate({ ...show, venueName: show.venue?.name ?? null }, now);
      if (candidate && show.startsAt) {
        const showOn = bandInstantDay(show.startsAt, zone, show.timezone) ?? today;
        candidates.push({ ...candidate, dueOn: bandAddDays(showOn, 1), dueType: "suggested" });
      }
    }
    for (const hold of holds) {
      const deadline = hold.holdExpiresOn ?? hold.targetDate;
      const daysLeft = deadline ? daysBetween(calendarStart, deadline) : MANAGER_TODAY_HOLD_WINDOW_DAYS;
      const expiresOn = hold.holdExpiresOn ? localDay(hold.holdExpiresOn) : null;
      const dayLabel = (value: Date) => holdDateLabel.format(new Date(`${localDay(value)}T12:00:00Z`));
      const state = holdState(expiresOn, today);
      const detail = [
        hold.venue ? `${hold.venue.name}.` : null,
        hold.targetDate ? `Show date ${dayLabel(hold.targetDate)}.` : null,
        hold.holdExpiresOn ? `Hold deadline ${dayLabel(hold.holdExpiresOn)}.` : null,
        state === "expired" ? holdNextStep(state, expiresOn, today)
          : "Record the show once the venue agrees to the date and terms."
      ].filter(Boolean).join(" ");
      const id = encodeURIComponent(hold.id);
      candidates.push({
        kind: "hold_expiring",
        key: `hold_expiring:${hold.id}`,
        title: `Show on hold: ${hold.title}`,
        detail,
        href: `/booking?opportunity=${id}#opportunity-${id}`,
        ...(deadline ? { dueOn: localDay(deadline) } : {}),
        ...(!hold.holdExpiresOn ? { dueType: "show_date" as const } : {}),
        urgency: 9 - Math.min(9, Math.floor(daysLeft / 4))
      });
    }
    for (const campaign of readyCampaigns) {
      const ready = campaign._count.recipients;
      const oneClick = profileReady && ready <= CAMPAIGN_BATCH_LIMIT;
      candidates.push({
        kind: "campaign_ready",
        key: `campaign_ready:${campaign.id}`,
        title: `Pitch ${plural(ready, "venue")}: ${campaign.name}`,
        detail: !profileReady
          ? "Save the home city, genre, venue size, and booking pitch on Pitch campaigns, then prepare. Nothing sends."
          : oneClick
            ? "Ready to pitch. Preparing puts the emails in Approvals; nothing sends."
            : `More than ${CAMPAIGN_BATCH_LIMIT} venues are ready. Pick a batch on the campaign page.`,
        href: "/booking-campaigns",
        count: ready,
        ...(oneClick
          ? { action: { type: "prepare_campaign" as const, campaignId: campaign.id, label: `Prepare ${plural(ready, "pitch", "pitches")}` } }
          : {})
      });
    }
    if (overdueTasks.length > 0) {
      const oldest = overdueTasks.reduce((max, task) => Math.max(max, task.dueAt ? daysBetween(task.dueAt, now) : 0), 0);
      candidates.push({
        kind: "overdue_tasks",
        key: "overdue_tasks",
        title: `Clear ${plural(overdueTasks.length, "overdue task")}`,
        detail: `The oldest is ${plural(oldest, "day")} late.`,
        href: "/tasks",
        count: overdueTasks.length,
        ...(overdueTasks[0]?.dueAt ? { dueOn: localDay(overdueTasks[0].dueAt) } : {}),
        urgency: oldest
      });
    }
    if (stalled > 0) {
      candidates.push({
        kind: "stalled_conversations",
        key: "stalled_conversations",
        title: `Nudge or close ${plural(stalled, "quiet booking")}`,
        detail: `No movement in ${MANAGER_TODAY_STALLED_DAYS}+ days.`,
        href: "/booking",
        count: stalled
      });
    }
    const topAction = nextActions.needsPerson[0];
    if (topAction) {
      const more = nextActions.needsPerson.length - 1;
      candidates.push({
        kind: "booking_next_action",
        key: `booking_next_action:${topAction.id}`,
        title: `${topAction.label}: ${topAction.title}`,
        detail: `${topAction.venueName ? `${topAction.venueName}. ` : ""}${topAction.reason}${
          more ? ` ${more} more booking${more === 1 ? "" : "s"} also need a person. The inbox lists every one.` : ""
        }`,
        href: "/booking-inbox#next-on-bookings",
        count: nextActions.needsPerson.length
      });
    }

    // Overdue show money. A show already waiting to be settled keeps one item.
    const settlePrompts = new Set(candidates.filter((item) => item.kind === "settle_shows").map((item) => item.key.split(":")[1] ?? ""));
    const money = moneyOverdueCandidates(artistId, await moneyOverdueRows(db, artistId, now, settlePrompts), now);
    candidates.push(...money.sort((a, b) => (b.urgency ?? 0) - (a.urgency ?? 0)).slice(0, PER_KIND));

    return candidates.map((item) => item.dueOn ? item :{ ...item, dueOn: today, dueType: "suggested" });
  }

  /**
   * One-click prepare. Each action only creates pending approvals through the
   * existing services, which re-check everything themselves. Nothing sends.
   */
  async prepare(
    artistId: string,
    input: ManagerTodayPrepareInput,
    actorLabel: string,
    actorOperatorId: string | null
  ): Promise<ManagerTodayPrepareResult> {
    if (input.type === "prepare_follow_ups") {
      const result = await this.followUps.prepare(artistId, {}, actorLabel, actorOperatorId);
      const approvalIds = result.approvals.map((entry) => entry.approval.id);
      return {
        type: input.type,
        prepared: result.prepared,
        approvalIds,
        message: result.prepared
          ? `${plural(result.prepared, "follow-up")} waiting in Approvals. Nothing was sent.`
          : "No follow-ups are due right now. Nothing was prepared."
      };
    }
    const campaign = await this.prisma.client.bookingCampaign.findFirst({
      where: { id: input.campaignId, artistId },
      select: { id: true, status: true, approvalRequestId: true }
    });
    if (!campaign || campaign.status !== BookingCampaignStatus.draft || campaign.approvalRequestId) {
      throw new BadRequestException("That campaign is no longer waiting to be prepared. Refresh Today.");
    }
    const result = await this.campaigns.prepareApproval(artistId, campaign.id, {}, actorLabel, actorOperatorId);
    const drafts = (result.approval.payload as { drafts?: unknown[] } | null)?.drafts;
    const prepared = Array.isArray(drafts) ? drafts.length : 0;
    return {
      type: input.type,
      prepared,
      approvalIds: [result.approval.id],
      message: `${plural(prepared, "pitch", "pitches")} waiting in Approvals. Nothing was sent.`
    };
  }
}
