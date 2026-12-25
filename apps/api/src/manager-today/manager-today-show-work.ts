import {
  BAND_MEMBERS_HREF,
  bandToday,
  isValidIanaTimeZone,
  opsWorkspaceHref,
  SHOW_PROMOTION_TASK_PREFIX,
  showPromotionDeadline,
  showPromotionHref,
  showPromotionTaskKey,
  type ManagerTodayCandidate
} from "@storyboard/shared";
import type { ShowReadiness } from "../operations/event-readiness";
import type { PrismaService } from "../prisma/prisma.service";

const DAY_MS = 86_400_000;
export const MANAGER_TODAY_ADVANCE_DAYS = 14;
const PROMOTION_LOOKBACK_DAYS = 60;
const PROMOTION_LOOKAHEAD_DAYS = 26;
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const days = (from: string, until: string) => Math.round((Date.parse(until) - Date.parse(from)) / DAY_MS);

export function todayAdvanceCandidates(rows: (ShowReadiness & { timezone: string | null })[], zone: string, now: Date): ManagerTodayCandidate[] {
  return rows.flatMap((show): ManagerTodayCandidate[] => {
    const timezoneGap = show.startsAt && (!show.timezone || !isValidIanaTimeZone(show.timezone)) ? {
      code: "timezone_missing", category: "schedule", title: "Venue timezone missing",
      detail: "The recorded time needs a venue timezone.",
      nextAction: "Check the public start time and record the timezone."
    } : null;
    const gap = show.gaps.find(({ code }) => code === "start_missing" || code === "advance_overdue")
      ?? timezoneGap ?? show.gaps.find(({ category }) => category !== "deal");
    if (!gap) return [];
    const showOn = show.startsAt ? bandToday(new Date(show.startsAt), show.timezone ?? zone) : null;
    const overdue = gap.code === "advance_overdue";
    return [{
      kind: "advance_due",
      key: `advance_due:${show.eventId}:${gap.code}`,
      title: `${gap.title} · ${show.title}`,
      detail: `${gap.detail} ${gap.nextAction}`,
      // A lineup step is not a show-details step: the person has to add or
      // reactivate people on Band profile, so Today opens that card directly.
      href: gap.code === "no_active_lineup" || gap.code === "lineup_all_inactive"
        ? BAND_MEMBERS_HREF
        : opsWorkspaceHref({ eventId: show.eventId, focus: gap.category === "performance" && gap.code === "setlist_missing" ? "setlist" : "details" }),
      dueOn: !overdue && showOn ? showOn : bandToday(now, zone),
      dueType: !overdue && showOn ? "show_date" : "suggested",
      urgency: show.daysUntil === null || overdue ? 9 : 9 - Math.min(9, show.daysUntil)
    }];
  });
}

export async function todayPromotionCandidates(db: PrismaService["client"], artistId: string, zone: string, now: Date): Promise<ManagerTodayCandidate[]> {
  const [tasks, unplanned] = await Promise.all([
    db.task.findMany({
      where: {
        artistId, status: { not: "done" }, sourceKey: { startsWith: SHOW_PROMOTION_TASK_PREFIX },
        dueAt: { lte: new Date(+now + 2 * DAY_MS) },
        event: { artistId, type: "gig", status: { in: ["confirmed", "completed"] }, startsAt: { gte: new Date(+now - PROMOTION_LOOKBACK_DAYS * DAY_MS) } }
      },
      orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      select: {
        id: true, title: true, dueAt: true, sourceKey: true,
        event: { select: { id: true, title: true, timezone: true, startsAt: true, status: true } }
      }
    }),
    db.bandEvent.findMany({
      where: {
        artistId, type: "gig", status: "confirmed", startsAt: { gte: now, lte: new Date(+now + PROMOTION_LOOKAHEAD_DAYS * DAY_MS) },
        tasks: { none: { artistId, sourceKey: { startsWith: SHOW_PROMOTION_TASK_PREFIX } } }
      },
      select: { id: true, title: true, startsAt: true, timezone: true },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      take: 50
    })
  ]);

  const dueTasks = tasks.flatMap((task): ManagerTodayCandidate[] => {
    const show = task.event;
    if (!show?.startsAt || !task.dueAt) return [];
    const today = bandToday(now, show.timezone ?? zone);
    const showOn = bandToday(show.startsAt, show.timezone ?? zone);
    const dueOn = dayOf(task.dueAt);
    const step = task.sourceKey?.slice(task.sourceKey.lastIndexOf(":") + 1);
    if (dueOn > today || (step !== "thank" && (show.status === "completed" || showOn < today))) return [];
    return [{
      kind: "promotion_due",
      key: `promotion_due:${task.id}`,
      title: `${task.title} · ${show.title}`,
      detail: dueOn < today ? "This promotion task is overdue. Open the kit to review the draft." : "This promotion task is due today. Open the kit to review the draft.",
      href: showPromotionHref(show.id, step),
      dueOn,
      urgency: step === "day-of" ? 9 : Math.min(days(dueOn, today), 8)
    }];
  });

  const plans = unplanned.flatMap((show): ManagerTodayCandidate[] => {
    if (!show.startsAt || !show.timezone || !isValidIanaTimeZone(show.timezone)) return [];
    const today = bandToday(now, show.timezone);
    const dueOn = showPromotionDeadline(bandToday(show.startsAt, show.timezone), "announce");
    if (dueOn > today) return [];
    return [{
      kind: "promotion_due",
      key: `promotion_due:${showPromotionTaskKey(show.id, "announce")}`,
      title: `Prepare promotion · ${show.title}`,
      detail: "The announcement date has arrived. Prepare the copy and schedule the remaining tasks.",
      href: showPromotionHref(show.id, "announce"),
      dueOn,
      urgency: Math.min(days(dueOn, today), 8)
    }];
  });
  return [...dueTasks, ...plans];
}
