import { BadRequestException, Injectable } from "@nestjs/common";
import {
  MANAGER_TODAY_HOLD_WINDOW_DAYS,
  MANAGER_TODAY_LIMIT,
  MANAGER_TODAY_STALLED_DAYS,
  applyTodayFeedback,
  rankManagerToday,
  SETTLE_PROMPT_AFTER_HOURS,
  SETTLE_PROMPT_WINDOW_DAYS,
  settlePromptCandidate,
  type ManagerTodayCandidate,
  type ManagerTodayList,
  type ManagerTodayPrepareInput,
  type TodayHiddenItem
} from "@storyboard/shared";
import {
  BookingAgentReplyStatus,
  BookingCampaignRecipientStatus,
  BookingCampaignStatus,
  BookingReplyIntent,
  BookingReplyProcessingStatus,
  BandEventStatus,
  BandEventType,
  BookingStage,
  DealStatus,
  SettlementStatus,
  TaskStatus
} from "../generated/prisma/enums";
import { BookingCampaignsService } from "../booking/booking-campaigns.service";
import { BookingFollowUpsService } from "../booking/booking-follow-ups.service";
import { BookingNextActionsService } from "../booking/booking-next-actions.service";
import { OperationalIntelligenceService } from "../operational-intelligence/operational-intelligence.service";
import { PrismaService } from "../prisma/prisma.service";

const DAY_MS = 86_400_000;
/** One approval batch per campaign holds at most this many recipients. */
const CAMPAIGN_BATCH_LIMIT = 25;
/** Per-kind caps keep one busy area from crowding out everything else. */
const PER_KIND = 3;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const daysBetween = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / DAY_MS));
const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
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
    private readonly nextActions: BookingNextActionsService
  ) {}

  /**
   * Read-only. Builds candidates from records the band already has, leaves out
   * what a person marked done, snoozed or never-suggest (listed back as
   * `hidden`), then ranks and caps the rest.
   */
  async today(artistId: string, now = new Date()): Promise<ManagerTodayResponse> {
    const [candidates, records] = await Promise.all([
      this.candidates(artistId, now),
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

  /** Every candidate for Today before feedback and the cap. */
  async candidates(artistId: string, now = new Date()): Promise<ManagerTodayCandidate[]> {
    const db = this.prisma.client;
    const stalledBefore = new Date(now.getTime() - MANAGER_TODAY_STALLED_DAYS * DAY_MS);
    const holdWindow = { gte: startOfUtcDay(now), lte: new Date(now.getTime() + MANAGER_TODAY_HOLD_WINDOW_DAYS * DAY_MS) };
    const [attention, venueReplies, offerReplies, agentReplies, offers, holds, readyCampaigns, overdueTasks, stalled, followUps, shows, nextActions] =
      await Promise.all([
        this.intelligence.getApprovalAttention(artistId),
        db.bookingReply.count({ where: { artistId, processingStatus: BookingReplyProcessingStatus.unread } }),
        db.bookingReply.count({
          where: { artistId, processingStatus: BookingReplyProcessingStatus.unread, intent: BookingReplyIntent.offer }
        }),
        db.bookingAgentReply.count({
          where: { artistId, status: { in: [BookingAgentReplyStatus.new, BookingAgentReplyStatus.escalated] } }
        }),
        db.bookingOpportunity.findMany({
          where: {
            artistId,
            stage: BookingStage.offer,
            deals: { none: { status: { in: [DealStatus.accepted, DealStatus.completed] } } }
          },
          select: { id: true, title: true, updatedAt: true, venue: { where: { artistId }, select: { name: true } } },
          orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
          take: PER_KIND
        }),
        db.bookingOpportunity.findMany({
          where: { artistId, stage: BookingStage.hold, OR: [{ holdExpiresOn: holdWindow }, { targetDate: holdWindow }] },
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
          where: { artistId, status: { not: TaskStatus.done }, dueAt: { lt: startOfUtcDay(now) }, bookingCampaignFollowUpFor: null },
          select: { dueAt: true }
        }),
        db.bookingOpportunity.count({
          where: { artistId, stage: { in: [BookingStage.outreach, BookingStage.conversation] }, updatedAt: { lt: stalledBefore } }
        }),
        this.followUps.list(artistId, now),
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
            id: true, title: true, status: true, startsAt: true, attendance: true, grossRevenueMinor: true, postShowNotes: true, relationshipOutcome: true,
            venue: { where: { artistId }, select: { name: true } },
            settlement: { select: { status: true } }
          },
          orderBy: [{ startsAt: "desc" }, { id: "asc" }],
          take: PER_KIND
        }),
        this.nextActions.list(artistId, now)
      ]);

    const candidates: ManagerTodayCandidate[] = [];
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
    if (venueReplies > 0) {
      candidates.push({
        kind: "venue_replies",
        key: "venue_replies",
        title: `Read ${plural(venueReplies, "venue reply", "venue replies")}`,
        detail: offerReplies > 0 ? `${plural(offerReplies, "looks", "look")} like an offer.` : "Venues wrote back to a pitch.",
        href: "/booking-inbox#needs-you",
        count: venueReplies,
        urgency: offerReplies > 0 ? 9 : Math.min(venueReplies, 8)
      });
    }
    if (agentReplies > 0) {
      candidates.push({
        kind: "agent_replies",
        key: "agent_replies",
        title: `Look at ${plural(agentReplies, "booking agent reply", "booking agent replies")}`,
        detail: "These need a person before anything else happens.",
        href: "/booking-inbox#needs-you",
        count: agentReplies
      });
    }
    if (attention.pendingDecision > 0) {
      candidates.push({
        kind: "approval_decisions",
        key: "approval_decisions",
        title: `Decide on ${plural(attention.pendingDecision, "approval")}`,
        detail: "Prepared work is waiting for a yes or no.",
        href: "/approvals#pending-decisions",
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
      candidates.push({
        kind: "offer_waiting",
        key: `offer_waiting:${offer.id}`,
        title: `Answer the offer: ${offer.title}`,
        detail: `${offer.venue?.name ? `${offer.venue.name}. ` : ""}Waiting ${plural(waiting, "day")} for a decision.`,
        href: "/booking",
        urgency: waiting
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
        href: "/booking-campaigns",
        count: dueFollowUps.length,
        urgency: Math.min(dueFollowUps.length, 9),
        action: { type: "prepare_follow_ups", label: `Prepare ${plural(dueFollowUps.length, "follow-up")}` }
      });
    }
    for (const show of shows) {
      const candidate = settlePromptCandidate({ ...show, venueName: show.venue?.name ?? null }, now);
      if (candidate) candidates.push(candidate);
    }
    for (const hold of holds) {
      const deadline = hold.holdExpiresOn ?? hold.targetDate;
      const daysLeft = deadline ? daysBetween(startOfUtcDay(now), deadline) : MANAGER_TODAY_HOLD_WINDOW_DAYS;
      const detail = [
        hold.venue ? `${hold.venue.name}.` : null,
        hold.targetDate ? `Show date ${holdDateLabel.format(hold.targetDate)}.` : null,
        hold.holdExpiresOn ? `Hold deadline ${holdDateLabel.format(hold.holdExpiresOn)}.` : null,
        "Record the show once the venue agrees to the date and terms."
      ].filter(Boolean).join(" ");
      const id = encodeURIComponent(hold.id);
      candidates.push({
        kind: "hold_expiring",
        key: `hold_expiring:${hold.id}`,
        title: `Show on hold: ${hold.title}`,
        detail,
        href: `/booking?opportunity=${id}#opportunity-${id}`,
        urgency: 9 - Math.min(9, Math.floor(daysLeft / 4))
      });
    }
    for (const campaign of readyCampaigns) {
      const ready = campaign._count.recipients;
      const oneClick = ready <= CAMPAIGN_BATCH_LIMIT;
      candidates.push({
        kind: "campaign_ready",
        key: `campaign_ready:${campaign.id}`,
        title: `Pitch ${plural(ready, "venue")}: ${campaign.name}`,
        detail: oneClick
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

    return candidates;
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
