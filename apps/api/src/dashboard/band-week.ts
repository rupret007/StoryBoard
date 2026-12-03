import { dateTimeLocalToIso, instantToDateTimeLocal } from "@storyboard/shared";
import { dateOnly, eventLocalDate, schedulingConflicts, timeOffInclude } from "../operations/member-unavailability";
import { effectiveEnd } from "../operations/rehearsal-schedule";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import type { PrismaService } from "../prisma/prisma.service";

const dayMs = 86_400_000;
const pageSize = 200;

export function bandWeekWindow(now: Date, timezone: string | null = null) {
  const local = instantToDateTimeLocal(now, timezone?.trim() || "UTC");
  const next = new Date(now.getTime() + 14 * dayMs);
  if (local.ok) {
    // Advance the local calendar date, then restore the offset at the other end.
    const wallTime = new Date(`${local.value}Z`);
    wallTime.setUTCDate(wallTime.getUTCDate() + 14);
    const end = dateTimeLocalToIso(wallTime.toISOString().slice(0, 16), timezone?.trim() || "UTC");
    if (end.ok) next.setTime(Date.parse(end.value) + now.getUTCSeconds() * 1000 + now.getUTCMilliseconds());
  }
  return {
    until: next,
    fromDay: eventLocalDate({ startsAt: now, timezone }) ?? dateOnly(now),
    toDay: eventLocalDate({ startsAt: new Date(next.getTime() - 1), timezone }) ?? dateOnly(next)
  };
}

type TimeOffDate = { bandMemberId: string; bandMember: { name: string }; startsOn: Date | string };

export function upcomingAway(blocks: TimeOffDate[], occurrences: TimeOffDate[], fromDay: string) {
  const rows = [
    ...blocks.map((block) => ({ block, recurring: false })),
    ...occurrences.map((block) => ({ block, recurring: true }))
  ].map(({ block: { bandMemberId, bandMember: { name }, startsOn }, recurring }) => {
    const start = typeof startsOn === "string" ? startsOn : dateOnly(startsOn);
    return { bandMemberId, name, date: start < fromDay ? fromDay : start, recurring };
  });
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name) ||
    a.bandMemberId.localeCompare(b.bandMemberId)).slice(0, 20);
}

// Batch by ID so counts and the first upcoming rows stay accurate in larger bands.
async function readInPages<T extends { id: string }>(read: (after: string) => Promise<T[]>) {
  const rows: T[] = [];
  let after = "";
  for (;;) {
    const page = await read(after);
    rows.push(...page);
    const last = page.at(-1);
    if (!last || page.length < pageSize) return rows;
    after = last.id;
  }
}

export async function readBandWeek(db: PrismaService["client"], artistId: string, operatorId: string, now = new Date()) {
  const [settings, lowStock, unsettledShows, myOpenTasks] = await Promise.all([
    db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } }),
    db.merchItem.findMany({
      where: { artistId, active: true, lowStockAt: { not: null }, onHand: { lte: db.merchItem.fields.lowStockAt } },
      select: { id: true, name: true, variant: true, onHand: true, lowStockAt: true },
      orderBy: [{ onHand: "asc" }, { name: "asc" }, { id: "asc" }],
      take: 10
    }),
    db.bandEvent.count({
      where: {
        artistId, type: "gig", status: "confirmed",
        startsAt: { gte: new Date(now.getTime() - 60 * dayMs), lt: now },
        OR: [
          { settlement: null },
          { settlement: { is: { OR: [{ artistId: { not: artistId } }, { status: { not: "finalized" } }] } } }
        ]
      }
    }),
    db.task.count({ where: { artistId, status: { not: "done" }, bandMember: { artistId, linkedOperatorId: operatorId } } })
  ]);
  const { until, fromDay, toDay } = bandWeekWindow(now, settings?.timezone);
  const events = await readInPages((after) => db.bandEvent.findMany({
    where: { artistId, id: { gt: after }, type: { in: ["gig", "rehearsal"] }, status: { not: "cancelled" }, startsAt: { gte: now, lt: until } },
    select: {
      id: true, title: true, type: true, startsAt: true, endsAt: true, timezone: true, locationName: true, status: true,
      venue: { where: { artistId }, select: { name: true } }
    },
    orderBy: { id: "asc" }, take: pageSize
  }));
  const dated = events.flatMap(({ id, title, startsAt, endsAt, type, timezone, locationName, status, venue }) => {
    if (!startsAt) return [];
    const day = eventLocalDate({ startsAt, timezone }) ?? dateOnly(startsAt);
    const throughDay = type === "rehearsal"
      ? eventLocalDate({ startsAt: new Date(effectiveEnd(startsAt, endsAt) - 1), timezone }) ?? day
      : day;
    return [{ day, throughDay, type, view: { id, title, startsAt, timezone, locationName: locationName ?? venue?.name ?? null, status } }];
  }).sort((a, b) => a.view.startsAt.getTime() - b.view.startsAt.getTime());

  // An event's recorded timezone can put its conflict date outside the band's display window.
  const [firstDay, lastDay] = dated.reduce<[string, string]>(([first, last], { day, throughDay }) =>
    [day < first ? day : first, throughDay > last ? throughDay : last], [fromDay, toDay]);
  const [blocks, ruleRows] = await Promise.all([
    readInPages((after) => db.memberUnavailability.findMany({
      where: { artistId, id: { gt: after }, startsOn: { lte: new Date(lastDay) }, endsOn: { gte: new Date(firstDay) } },
      select: { id: true, bandMemberId: true, startsOn: true, endsOn: true, ...timeOffInclude },
      orderBy: { id: "asc" }, take: pageSize
    })),
    readInPages((after) => db.memberUnavailabilityRule.findMany({
      where: { artistId, id: { gt: after }, startsOn: { lte: new Date(lastDay) }, OR: [{ untilOn: null }, { untilOn: { gte: new Date(firstDay) } }] },
      select: { id: true, bandMemberId: true, startsOn: true, untilOn: true, frequency: true, weekday: true, dayOfMonth: true, ...timeOffInclude },
      orderBy: { id: "asc" }, take: pageSize
    }))
  ]);
  const rules = ruleRows.map((rule) => ruleDates({ ...rule, note: null }));
  return {
    nextShow: dated.find(({ type }) => type === "gig")?.view ?? null,
    nextRehearsal: dated.find(({ type }) => type === "rehearsal")?.view ?? null,
    away: upcomingAway(blocks.filter(({ startsOn, endsOn }) => dateOnly(startsOn) <= toDay && dateOnly(endsOn) >= fromDay),
      expandRules(rules, fromDay, toDay), fromDay),
    conflicts: dated.filter(({ day, throughDay }) =>
      schedulingConflicts(artistId, day, [...blocks, ...expandRules(rules, day, throughDay)], [], throughDay).length > 0).length,
    lowStock,
    unsettledShows,
    myOpenTasks
  };
}
