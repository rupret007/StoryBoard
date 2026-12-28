import { readCommentAlerts } from "../manager/comment-review";
import { receiptDeliveries, recipientSendEvidence } from "../booking/booking-send-evidence";
import { AutomationService } from "../automation/automation.service";
import { HomeScorecardService } from "./home-scorecard.service";
import { Injectable } from "@nestjs/common";
import {
  buildNextShowReadiness, pickNextShowForReadiness, settledData, taskOverdueUtcCutoff,
  type ReadinessShow
} from "@storyboard/shared";
import { ArtistMembershipRole, BookingStage } from "../generated/prisma/enums";
import { ManagerTodayService } from "../manager-today/manager-today.service";
import { NetworkingService } from "../networking/networking.service";
import { pendingDecisionWhere } from "../operational-intelligence/approval-attention";
import { OperationalIntelligenceService, type ApprovalAttention } from "../operational-intelligence/operational-intelligence.service";
import { PrismaService } from "../prisma/prisma.service";
import { SetupService } from "../setup/setup.service";
import { weeklyRecommendations } from "../summary/weekly-recommendations";
import { readBandWeek } from "./band-week";

type Db = PrismaService["client"];

// Home needs the briefing counts, never the full summary's audit, approvals or command history.
export function dashboardMetrics(db: Db, artistId: string, now: Date, attention: Promise<ApprovalAttention>) {
  const overdueWhere = { artistId, status: { not: "done" as const }, dueAt: { lt: taskOverdueUtcCutoff(now) } };
  const pipeline = db.bookingOpportunity.findMany({ where: { artistId }, select: { stage: true } })
    .then((rows) => {
      const byStage: Record<string, number> = {};
      for (const stage of Object.values(BookingStage)) byStage[stage] = 0;
      for (const row of rows) byStage[row.stage]!++;
      return { byStage, total: rows.length, active: rows.length - byStage.closed! };
    });
  const counts = Promise.all([pipeline, db.task.count({ where: overdueWhere }), attention]);
  const stats = Promise.all([
    counts, db.venue.count({ where: { artistId } }), db.contact.count({ where: { artistId } }),
    db.task.count({ where: { artistId } })
  ]).then(([[bookings, overdueTasks, approvalAttention], venues, contacts, tasks]) => ({
    artistId, venues, contacts, bookingOpportunities: bookings.total, activeOpportunities: bookings.active,
    tasks, overdueTasks, pendingApprovals: approvalAttention.pendingDecision, approvalAttention
  }));
  return {
    stats,
    summary: async () => {
      const [bookings, overdue, approvals] = await counts;
      return {
        bookingPipelineByStage: bookings.byStage,
        recommendations: weeklyRecommendations(approvals, overdue, bookings.active - bookings.byStage.confirmed!)
      };
    },
    overdueWhere
  };
}

// A missing section stays unknown. Independent reads can still render.
async function section<T>(read: () => Promise<T>): Promise<T | null> {
  try { return await read(); } catch { return null; }
}

@Injectable()
export class DashboardHomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly intelligence: OperationalIntelligenceService,
    private readonly manager: ManagerTodayService,
    private readonly setup: SetupService,
    private readonly networking: NetworkingService,
    private readonly scorecards: HomeScorecardService,
    private readonly automationService: AutomationService
  ) {}

  async read(artistId: string, operatorId: string, role: ArtistMembershipRole, now = new Date()) {
    const db = this.prisma.client;
    const generatedAt = now.toISOString();
    // Viewers get the next confirmed gig only. Management reads stay off this path.
    if (role === ArtistMembershipRole.viewer) {
      const bandmateShow = await section(() => readBandmateShow(db, artistId, now));
      return { artistId, generatedAt, bandmateShow };
    }
    const attention = this.intelligence.getApprovalAttention(artistId, role);
    const metrics = dashboardMetrics(db, artistId, now, attention);
    // A missing preview must not hide the decision count or disable the link.
    const oldestPending = section(async () => {
      if (!(await attention).pendingDecision) return null;
      return db.approvalRequest.findFirst({
        where: pendingDecisionWhere(artistId, role),
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { title: true }
      });
    });
    const confirmed = section(() => readBandmateShow(db, artistId, now));
    const week = section(async () => {
      const [schedule, snapshot] = await Promise.all([readBandWeek(db, artistId, operatorId, now), confirmed]);
      // Home's next show has no cutoff. Keep the two-week window for the rest of the schedule.
      const show = snapshot?.show;
      if (!show?.startsAt) return schedule;
      return {
        ...schedule,
        nextShow: {
          id: show.eventId, title: show.title, startsAt: new Date(show.startsAt),
          timezone: show.timezone, locationName: show.venueName, status: "confirmed" as const
        }
      };
    });
    const [stats, tasks, summary, insights, setupStatus, bandWeek, today, networkLeads, whatsWorking, pitches, readiness, scorecard, automation, bandmateShow, commentAlerts] =
      await Promise.all([
        section(() => metrics.stats),
        section(() => db.task.findMany({
          where: metrics.overdueWhere, select: { id: true, title: true, dueAt: true },
          orderBy: [{ dueAt: "asc" }, { updatedAt: "desc" }], take: 8
        })),
        section(metrics.summary),
        section(async () => {
          const { bookingHealth, priorityActions } = await this.intelligence.getInsights(artistId, attention);
          return { bookingHealth, priorityActions };
        }),
        section(() => this.setup.get(artistId)),
        week,
        section(async () => ({
          ...await this.manager.today(artistId, now, operatorId, attention),
          artistId, canPrepare: role === ArtistMembershipRole.owner || role === ArtistMembershipRole.member
        })),
        section(async () => {
          const { suggestedCount, rows } = await this.networking.list(artistId, { view: "leads", limit: 3 }, now, operatorId);
          return { suggestedCount, rows: rows.map(({ id, kind, name, reasons, nextStep }) =>
            ({ id, kind, name, reasons, nextStep: { state: nextStep.state } })) };
        }),
        section(() => this.manager.whatsWorking(artistId, now)),
        section(async () => (await db.bookingCampaign.findMany({
          where: { artistId },
          select: {
            id: true, name: true, updatedAt: true, createdAt: true,
            recipients: {
              where: { prospect: { artistId }, status: { notIn: ["needs_contact", "ready"] } },
              select: {
                id: true, status: true, createdAt: true, updatedAt: true, manualSendReportedAt: true,
                deliveries: receiptDeliveries(artistId),
                prospect: { select: { name: true, city: true } },
                contact: { where: { artistId }, select: { fullName: true } }
              },
              orderBy: { createdAt: "asc" }
            }
          },
          orderBy: { updatedAt: "desc" }
        })).map(campaign => ({
          ...campaign, recipients: campaign.recipients.map(row => recipientSendEvidence(row, artistId, campaign.id))
        }))),
        section(() => readReadiness(db, artistId, week, now)),
        section(() => this.scorecards.read(artistId, now)),
        section(async () => {
          const { artistId: id, settings, canEdit, today, inQuietHours } =
            await this.automationService.view(artistId, role === ArtistMembershipRole.owner, now);
          return { artistId: id, settings, canEdit, today, inQuietHours };
        }),
        confirmed,
        role === ArtistMembershipRole.owner ? section(() => readCommentAlerts(db, artistId, operatorId)) : null
      ]);
    return {
      artistId, generatedAt, stats, tasks, summary, insights, setupStatus, bandWeek, today, networkLeads,
      whatsWorking, pitches, readiness, scorecard, automation, bandmateShow, commentAlerts,
      oldestPendingTitle: (await oldestPending)?.title ?? null
    };
  }
}

async function readBandmateShow(db: Db, artistId: string, now: Date) {
  const generatedAt = now.toISOString();
  // Confirmed upcoming gigs only, including dates beyond this week. Holds, undated
  // rows and other bands stay out. Timezone is the event's recorded zone.
  const event = await db.bandEvent.findFirst({
    where: { artistId, type: "gig", status: "confirmed", startsAt: { gte: now } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: {
      id: true, artistId: true, title: true, startsAt: true, timezone: true, locationName: true,
      loadInAt: true, setlistId: true,
      venue: { where: { artistId }, select: { name: true } },
      setlist: { where: { artistId }, select: { id: true, name: true, artistId: true } }
    }
  });
  if (!event) return { artistId, state: "empty" as const, generatedAt, show: null };
  if (event.artistId !== artistId) {
    return { artistId, state: "unavailable" as const, generatedAt, show: null };
  }
  const assignedId = typeof event.setlistId === "string" && event.setlistId.trim() ? event.setlistId : null;
  const setlist = event.setlist && event.setlist.artistId === artistId && event.setlist.id === assignedId
    ? event.setlist : null;
  return {
    artistId,
    state: "ready" as const,
    generatedAt,
    show: {
      artistId,
      eventId: event.id,
      title: event.title,
      startsAt: event.startsAt?.toISOString() ?? null,
      timezone: event.timezone,
      venueName: event.locationName ?? event.venue?.name ?? null,
      loadInAt: event.loadInAt?.toISOString() ?? null,
      setlistId: setlist?.id ?? null,
      setlistName: setlist?.name ?? null,
      setlistAssigned: Boolean(assignedId)
    }
  };
}

async function readReadiness(
  db: Db, artistId: string, week: Promise<Awaited<ReturnType<typeof readBandWeek>> | null>, now: Date
) {
  const [bandWeek, started] = await Promise.all([
    week,
    section(() => db.bandEvent.findMany({
      where: {
        artistId, type: "gig", status: { notIn: ["completed", "cancelled"] }, startsAt: { lt: now },
        OR: [{ endsAt: { gte: now } }, { curfewAt: { gte: now } }, { startsAt: { gte: new Date(+now - 2 * 3600_000) } }]
      },
      select: { id: true, title: true, status: true, startsAt: true, endsAt: true, curfewAt: true }
    }))
  ]);
  const shows: ReadinessShow[] = (started ?? []).flatMap((event) => event.startsAt ? [{
    artistId, ...event, startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt?.toISOString() ?? null, curfewAt: event.curfewAt?.toISOString() ?? null
  }] : []);
  const next = bandWeek?.nextShow;
  if (next) shows.push({ ...next, artistId, startsAt: next.startsAt.toISOString() });
  const show = pickNextShowForReadiness(shows, artistId, now);
  if (!show) return null;

  // Only the readiness labels and links leave the API, never lyric text or deal terms.
  const lyrics = { lyrics: true, lyricsUrl: true } as const;
  const [event, songs, deals] = await Promise.allSettled([
    db.bandEvent.findFirst({
      where: { artistId, id: show.id },
      select: {
        id: true,
        setlist: {
          where: { artistId },
          select: { id: true, items: {
            where: { itemType: "song", OR: [{ songId: null }, { song: { artistId } }] },
            select: { itemType: true, song: { select: lyrics } }
          } }
        }
      }
    }),
    db.song.findMany({ where: { artistId, active: true }, select: lyrics }),
    db.dealOffer.findMany({ where: { artistId, eventId: show.id }, select: { eventId: true, status: true } })
  ]);
  return buildNextShowReadiness({ show, event: settledData(event), songs: settledData(songs), deals: settledData(deals) });
}
