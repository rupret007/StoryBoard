import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  assertSocialDraftWeek,
  bandAddDays,
  bandTimeZone,
  buildSocialWeeklyPlan,
  presentSocialAnalyticsSnapshotList,
  presentSocialWeeklyPlanList,
  presentStoredAnalyticsSnapshot,
  presentStoredWeeklyPlan,
  resolveWeeklyPlanVoice,
  socialWeekForInstant,
  socialWeekInstant,
  socialWeeklyPlanDraftRequestSchema,
  SOCIAL_ANALYTICS_SNAPSHOT_LIST_CAP,
  SOCIAL_WEEKLY_PLAN_LIST_CAP,
  SOCIAL_WEEKLY_PLAN_VERSION,
  SocialWeeklyPlanInputError,
  type SocialAnalyticsSnapshotList,
  type SocialAnalyticsSnapshotView,
  type SocialVoiceKey,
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
 * Local weekly drafts and recorded analytics snapshots for one band.
 * Nothing here calls a social network, creates an approval, or sends a post.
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
    const ctx = await this.context(this.prisma.client, artistId, now);
    const rows = await this.prisma.client.socialAnalyticsSnapshot.findMany({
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
    const artist = await db.artist.findUnique({ where: { id: artistId }, select: { id: true, name: true } });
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
      undatedConfirmedShows
    };
  }
}
