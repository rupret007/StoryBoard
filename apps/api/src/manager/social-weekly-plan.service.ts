import { requireFeature } from "../plan/entitlements";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  assertSocialDraftWeek,
  bandAddDays,
  bandTimeZone,
  buildSocialWeeklyPlan,
  bindPrelaunchSnapshot,
  buildPrelaunchAnalyticsReport,
  readMetricoolBandRecord,
  parseSocialAnalyticsSnapshot,
  presentSocialAnalyticsSnapshotList,
  presentSocialWeeklyPlanList,
  presentStoredAnalyticsSnapshot,
  presentStoredWeeklyPlan,
  resolveWeeklyPlanVoice,
  socialWeekForInstant,
  socialWeekInstant,
  socialWeeklyPlanApprovalPayload,
  socialWeeklyPlanDraftRequestSchema,
  weeklyPlanApprovalNotice,
  PRELAUNCH_SNAPSHOT_READ_CAP,
  PrelaunchAnalyticsInputError,
  SOCIAL_ANALYTICS_SNAPSHOT_LIST_CAP,
  SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION,
  SOCIAL_WEEKLY_PLAN_LIST_CAP,
  SOCIAL_WEEKLY_PLAN_VERSION,
  SocialWeeklyPlanInputError,
  type PrelaunchAnalyticsReport,
  type SocialAnalyticsSnapshotList,
  type SocialAnalyticsSnapshotView,
  type SocialVoiceKey,
  type SocialWeeklyPlanApprovalResult,
  type SocialWeeklyPlanList,
  type SocialWeeklyPlanView
} from "@storyboard/shared";
import { Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

type PlanDb = PrismaService["client"] | Prisma.TransactionClient;

const SHOW_SELECT = {
  id: true,
  artistId: true,
  type: true,
  status: true,
  title: true,
  startsAt: true,
  timezone: true,
  locationName: true
} as const;

/**
 * Local weekly drafts, one-pass week approval, and pasted analytics snapshots.
 * Approval writes local ApprovalRequest rows only. Nothing here calls a network or sends a post.
 */
@Injectable()
export class SocialWeeklyPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  async listPlans(artistId: string, now = new Date()): Promise<SocialWeeklyPlanList> {
    return this.listPlansOn(this.prisma.client, artistId, now);
  }

  async getPlan(artistId: string, id: string): Promise<SocialWeeklyPlanView> {
    const row = await this.prisma.client.socialWeeklyPlan.findFirst({ where: { id, artistId } });
    if (!row) throw new NotFoundException("Weekly plan not found");
    return presentStoredWeeklyPlan(row);
  }

  async listSnapshots(artistId: string, now = new Date()): Promise<SocialAnalyticsSnapshotList> {
    return this.listSnapshotsOn(this.prisma.client, artistId, now);
  }

  /** Dec 17 pre-launch report for the open band. No platform is called. */
  async prelaunchReport(artistId: string, now = new Date()): Promise<PrelaunchAnalyticsReport> {
    return this.prelaunchReportOn(this.prisma.client, artistId, now);
  }

  async getSnapshot(artistId: string, id: string, now = new Date()): Promise<SocialAnalyticsSnapshotView> {
    const ctx = await this.context(this.prisma.client, artistId, now);
    const row = await this.prisma.client.socialAnalyticsSnapshot.findFirst({ where: { id, artistId } });
    const view = row ? presentStoredAnalyticsSnapshot(row, ctx.timeZone) : null;
    if (!view || view.artistId !== artistId) throw new NotFoundException("Analytics snapshot not found");
    return view;
  }

  /**
   * Saves a Monday draft from confirmed shows and ready media.
   * A week that is already waiting or approved is left unchanged.
   */
  async draftPlan(
    artistId: string,
    raw: unknown,
    actor: { label: string; operatorId: string },
    now = new Date()
  ): Promise<SocialWeeklyPlanList> {
    await requireFeature(this.prisma.client, artistId, "batch_weekly_plan");
    const parsed = socialWeeklyPlanDraftRequestSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      throw new BadRequestException("The weekly plan draft was not valid. Nothing was posted.");
    }
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const saved = await this.saveDraft(tx, artistId, parsed.data.weekStart, actor, now);
        return this.listPlansOn(tx, artistId, now, saved.voiceKey, saved.timeZone);
      });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      if (error instanceof SocialWeeklyPlanInputError) throw new BadRequestException(error.message);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("This week's draft changed while saving. Reload and try again. Nothing was posted.");
      }
      throw error;
    }
  }

  /**
   * Approves one drafted week in a single pass.
   * Each readable item gets one local ApprovalRequest. Re-approval does not add another.
   * No send log is written and no platform is called.
   */
  async approvePlan(
    artistId: string,
    id: string,
    actor: { label: string; operatorId: string },
    now = new Date()
  ): Promise<SocialWeeklyPlanApprovalResult> {
    await requireFeature(this.prisma.client, artistId, "batch_weekly_plan");
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new NotFoundException("Weekly plan not found");
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const row = await tx.socialWeeklyPlan.findFirst({ where: { id, artistId } });
        if (!row || row.artistId !== artistId) throw new NotFoundException("Weekly plan not found");
        const view = presentStoredWeeklyPlan(row);
        if (view.artistId !== artistId) throw new NotFoundException("Weekly plan not found");
        if (view.unreadable) throw new BadRequestException("This weekly plan could not be read. Nothing was posted.");
        if (view.items.length === 0) throw new BadRequestException("This week has no items to approve. Nothing was posted.");
        if (view.status === "pending_approval") {
          throw new ConflictException("This week is not a draft. Nothing was posted.");
        }
        if (view.status !== "drafted" && view.status !== "approved") {
          throw new ConflictException("This week is not a draft. Nothing was posted.");
        }
        const eventIds = [...new Set(view.items.flatMap((item) => item.eventId ? [item.eventId] : []))];
        const events = eventIds.length === 0 ? [] : await tx.bandEvent.findMany({
          where: { artistId, id: { in: eventIds } },
          select: { id: true, artistId: true }
        });
        const ownedEvents = new Set(events.filter((event) => event.artistId === artistId).map((event) => event.id));
        const approvals: { id: string; itemId: string }[] = [];
        let createdCount = 0;
        for (const item of view.items) {
          const spec = socialWeeklyPlanApprovalPayload(view, item, item.eventId ? ownedEvents.has(item.eventId) : false);
          const existing = await tx.approvalRequest.findUnique({
            where: { artistId_sourceKey: { artistId, sourceKey: spec.sourceKey } }
          });
          if (existing) {
            this.assertLocalWeekApproval(existing, artistId, view.id, item.id);
            approvals.push({ id: existing.id, itemId: item.id });
            continue;
          }
          const created = await tx.approvalRequest.create({
            data: {
              artistId,
              eventId: spec.eventId,
              title: spec.title,
              status: "approved",
              actionType: spec.actionType,
              payload: spec.payload,
              sourceKey: spec.sourceKey,
              proposedBy: actor.label,
              approvedBy: actor.label,
              approvedAt: now
            }
          });
          createdCount += 1;
          approvals.push({ id: created.id, itemId: item.id });
        }
        if (row.status !== "approved") {
          await tx.socialWeeklyPlan.update({ where: { id: row.id }, data: { status: "approved" } });
        }
        await this.audit.log({
          artistId,
          aggregateType: "SocialWeeklyPlan",
          aggregateId: row.id,
          action: createdCount === 0 && row.status === "approved" ? "social_weekly_plan.approve_replayed" : "social_weekly_plan.approved",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: {
            weekStart: view.weekStart,
            itemCount: view.items.length,
            createdCount,
            approvalCount: approvals.length,
            publishes: false,
            externalWrites: false
          }
        }, tx);
        const list = await this.listPlansOn(tx, artistId, now);
        return {
          version: SOCIAL_WEEKLY_PLAN_VERSION,
          artistId,
          planId: row.id,
          status: "approved",
          createdCount,
          approvalCount: approvals.length,
          approvals,
          publishes: false,
          externalWrites: false,
          notice: weeklyPlanApprovalNotice(),
          list
        };
      });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("This week was just approved. Reload to see it. Nothing was posted.");
      }
      throw error;
    }
  }

  /**
   * Stores one pasted analytics snapshot for this band.
   * The body is validated and secret-like fields are rejected. No platform is called.
   */
  async recordSnapshot(
    artistId: string,
    raw: unknown,
    actor: { label: string; operatorId: string },
    now = new Date()
  ): Promise<SocialAnalyticsSnapshotList> {
    let parsed;
    try {
      parsed = parseSocialAnalyticsSnapshot(raw, now);
    } catch (error) {
      if (error instanceof SocialWeeklyPlanInputError) throw new BadRequestException(error.message);
      throw error;
    }
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const ctx = await this.context(tx, artistId, now);
        let bound;
        try {
          bound = bindPrelaunchSnapshot(parsed, ctx.voiceKey);
        } catch (error) {
          if (error instanceof PrelaunchAnalyticsInputError) throw new BadRequestException(error.message);
          throw error;
        }
        const row = await tx.socialAnalyticsSnapshot.create({
          data: {
            artistId,
            platform: bound.platform,
            capturedAt: bound.capturedAt,
            metrics: bound.metrics as Prisma.InputJsonObject
          }
        });
        if (row.artistId !== artistId) throw new NotFoundException("Band not found");
        await this.audit.log({
          artistId,
          aggregateType: "SocialAnalyticsSnapshot",
          aggregateId: row.id,
          action: "social_analytics_snapshot.recorded",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: {
            platform: bound.platform,
            cadence: bound.metrics.cadence ?? null,
            baselineKind: bound.metrics.baselineKind ?? null,
            siteCode: bound.metrics.siteCode ?? null,
            metricKeys: Object.keys(bound.metrics).filter((key) => key !== "cadence"),
            externalReads: false,
            publishes: false
          }
        }, tx);
        return this.listSnapshotsOn(tx, artistId, now);
      });
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      throw error;
    }
  }

  private assertLocalWeekApproval(
    existing: {
      artistId: string;
      actionType: string;
      status: string;
      sourceKey: string | null;
      approvedAt: Date | null;
      executionAttemptedAt: Date | null;
      payload: unknown;
    },
    artistId: string,
    planId: string,
    itemId: string
  ) {
    const payload = existing.payload && typeof existing.payload === "object" && !Array.isArray(existing.payload)
      ? existing.payload as Record<string, unknown>
      : {};
    const sameItem = payload.planId === planId && payload.itemId === itemId && payload.publishes === false && payload.externalWrites === false;
    if (
      existing.artistId !== artistId ||
      existing.actionType !== SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION ||
      existing.status !== "approved" ||
      !existing.approvedAt ||
      existing.executionAttemptedAt ||
      !sameItem
    ) {
      throw new ConflictException("This week is already tied to different work. Nothing was posted.");
    }
  }

  private async saveDraft(
    db: PlanDb,
    artistId: string,
    requestedWeek: string | undefined,
    actor: { label: string; operatorId: string },
    now: Date
  ) {
    const ctx = await this.context(db, artistId, now);
    let week;
    try {
      week = assertSocialDraftWeek(requestedWeek ?? ctx.week.weekStart, now, ctx.timeZone);
    } catch (error) {
      if (error instanceof SocialWeeklyPlanInputError) throw new BadRequestException(error.message);
      throw error;
    }
    const from = new Date(`${bandAddDays(week.weekStart, -2)}T00:00:00.000Z`);
    const to = new Date(`${bandAddDays(week.weekEnd, 40)}T00:00:00.000Z`);
    const [shows, assets] = await Promise.all([
      db.bandEvent.findMany({
        where: { artistId, type: "gig", status: "confirmed", startsAt: { gte: from, lt: to } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        select: SHOW_SELECT
      }),
      db.socialMediaAsset.findMany({
        where: { artistId, uploadStatus: "ready" },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: 12,
        select: { id: true, artistId: true, filename: true, kind: true, uploadStatus: true }
      })
    ]);
    const draft = buildSocialWeeklyPlan({
      artistId,
      now,
      voiceKey: ctx.voiceKey,
      timeZone: ctx.timeZone,
      weekStart: week.weekStart,
      shows,
      assets,
      undatedConfirmedShows: ctx.undatedConfirmedShows
    });
    const items = {
      version: SOCIAL_WEEKLY_PLAN_VERSION,
      timeZone: draft.timeZone,
      voiceKey: draft.voiceKey,
      undatedConfirmedShows: draft.source.undatedConfirmedShows,
      items: draft.items
    } satisfies Prisma.InputJsonObject;
    const weekStart = socialWeekInstant(draft.weekStart);
    const existing = await db.socialWeeklyPlan.findUnique({
      where: { artistId_weekStart: { artistId, weekStart } }
    });
    if (existing && existing.status !== "drafted") {
      throw new ConflictException("This week is already past draft. Nothing was posted.");
    }
    const row = existing
      ? await db.socialWeeklyPlan.update({ where: { id: existing.id }, data: { items, status: "drafted" } })
      : await db.socialWeeklyPlan.create({ data: { artistId, weekStart, status: "drafted", items } });
    await this.audit.log({
      artistId,
      aggregateType: "SocialWeeklyPlan",
      aggregateId: row.id,
      action: existing ? "social_weekly_plan.draft_refreshed" : "social_weekly_plan.drafted",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: {
        weekStart: draft.weekStart,
        itemCount: draft.items.length,
        confirmedShowCount: draft.source.confirmedShowCount,
        assetCount: draft.source.assetCount,
        voiceKey: draft.voiceKey,
        publishes: false,
        externalWrites: false
      }
    }, db);
    return { voiceKey: ctx.voiceKey, timeZone: ctx.timeZone };
  }

  private async prelaunchReportOn(db: PlanDb, artistId: string, now: Date): Promise<PrelaunchAnalyticsReport> {
    const ctx = await this.context(db, artistId, now);
    const rows = await db.socialAnalyticsSnapshot.findMany({
      where: { artistId },
      orderBy: [{ capturedAt: "desc" }, { id: "asc" }],
      take: PRELAUNCH_SNAPSHOT_READ_CAP
    });
    const snapshots = rows.flatMap((row) => {
      const view = presentStoredAnalyticsSnapshot(row, ctx.timeZone);
      return view && view.artistId === artistId ? [{
        platform: view.platform,
        capturedAt: view.capturedAt,
        metrics: view.metrics
      }] : [];
    });
    return buildPrelaunchAnalyticsReport({ voiceKey: ctx.voiceKey, snapshots, metricool: ctx.metricool });
  }

  private async listSnapshotsOn(db: PlanDb, artistId: string, now: Date): Promise<SocialAnalyticsSnapshotList> {
    const ctx = await this.context(db, artistId, now);
    const rows = await db.socialAnalyticsSnapshot.findMany({
      where: { artistId },
      orderBy: [{ capturedAt: "desc" }, { id: "asc" }],
      take: SOCIAL_ANALYTICS_SNAPSHOT_LIST_CAP
    });
    const snapshots = rows.flatMap((row) => {
      const view = presentStoredAnalyticsSnapshot(row, ctx.timeZone);
      return view && view.artistId === artistId ? [view] : [];
    });
    return presentSocialAnalyticsSnapshotList({ artistId, snapshots });
  }

  private async listPlansOn(
    db: PlanDb,
    artistId: string,
    now: Date,
    voiceKey?: SocialVoiceKey,
    timeZone?: string
  ): Promise<SocialWeeklyPlanList> {
    const ctx = voiceKey && timeZone
      ? { voiceKey, timeZone }
      : await this.context(db, artistId, now);
    const rows = await db.socialWeeklyPlan.findMany({
      where: { artistId },
      orderBy: [{ weekStart: "desc" }, { id: "asc" }],
      take: SOCIAL_WEEKLY_PLAN_LIST_CAP
    });
    return presentSocialWeeklyPlanList({
      artistId,
      voiceKey: ctx.voiceKey,
      timeZone: ctx.timeZone,
      now,
      plans: rows.map((row) => presentStoredWeeklyPlan(row)).filter((plan) => plan.artistId === artistId)
    });
  }

  private async context(db: PlanDb, artistId: string, now: Date) {
    const artist = await db.artist.findUnique({ where: { id: artistId }, select: { id: true, name: true, socialMetadata: true } });
    if (!artist || artist.id !== artistId) throw new NotFoundException("Band not found");
    const [voice, upcoming, undatedConfirmedShows] = await Promise.all([
      db.socialVoiceProfile.findUnique({ where: { artistId }, select: { voiceKey: true } }),
      db.bandEvent.findFirst({
        where: { artistId, type: "gig", status: "confirmed", startsAt: { gte: now } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        select: { timezone: true }
      }),
      db.bandEvent.count({ where: { artistId, type: "gig", status: "confirmed", startsAt: null } })
    ]);
    const timeZone = bandTimeZone(upcoming?.timezone);
    return {
      voiceKey: resolveWeeklyPlanVoice(voice?.voiceKey, artist.name),
      timeZone,
      week: socialWeekForInstant(now, timeZone),
      undatedConfirmedShows,
      metricool: readMetricoolBandRecord(artist.socialMetadata)
    };
  }
}
