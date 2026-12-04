import { Injectable } from "@nestjs/common";
import { bandToday, isValidIanaTimeZone } from "@storyboard/shared";
import { BandEventStatus, TaskStatus, TodayFeedbackState } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";
import { ManagerTodayService } from "./manager-today.service";

const DAY_MS = 86_400_000;
const zoneOr = (zone: string | null | undefined, fallback: string) => (zone && isValidIanaTimeZone(zone) ? zone : fallback);

/**
 * The daily digest, in the app only: what needs you, shows this week, tasks
 * due by tomorrow, and what you hid or finished. Read-only; it is never
 * emailed or sent from here.
 */
@Injectable()
export class ManagerDigestService {
  constructor(private readonly prisma: PrismaService, private readonly today: ManagerTodayService) {}

  async digest(artistId: string, now = new Date()) {
    const db = this.prisma.client;
    const [list, settings, shows, tasks, doneItems, comingBack] = await Promise.all([
      this.today.today(artistId, now),
      db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } }),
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
      })
    ]);
    const zone = zoneOr(settings?.timezone, "UTC");
    const date = bandToday(now, zone);
    const tomorrow = bandToday(new Date(now.getTime() + DAY_MS), zone);
    const due = tasks
      .map((task) => ({ id: task.id, title: task.title, dueOn: bandToday(task.dueAt!, zone) }))
      .filter((task) => task.dueOn <= tomorrow);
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
      comingBack: comingBack.map((item) => ({ title: item.title, until: item.hideUntil!.toISOString() }))
    };
  }
}
