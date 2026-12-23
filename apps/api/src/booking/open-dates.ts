import { defaultPreferredShowDays, isValidIanaTimeZone } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { dateOnly, eventLocalDate, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import { activeHoldWhere } from "./active-hold-where";
import { sharedMemberBusy } from "./shared-member-busy";

const horizonDays = 60;
const dayMs = 86_400_000;
type AvailabilityDb = Pick<Prisma.TransactionClient, "bandEvent" | "bookingOpportunity" |
  "memberUnavailability" | "memberUnavailabilityRule"> & Partial<Pick<Prisma.TransactionClient, "artistMembership" | "bandMember" | "managerSettings">>;

export async function bandOpenDates(db: AvailabilityDb, artistId: string, {
  now, timezone, weekdays, days = horizonDays, limit = 6
}: { now: Date; timezone?: string | null; weekdays: readonly number[]; days?: number; limit?: number }) {
  if (!weekdays.length || days <= 0 || limit <= 0) return [];
  const configured = timezone?.trim();
  const bandZone = configured && isValidIanaTimeZone(configured) ? configured : null;
  const zone = bandZone ?? "UTC";
  const today = Date.parse(eventLocalDate({ startsAt: now, timezone: zone })!);
  const first = new Date(today + dayMs);
  const last = new Date(today + days * dayMs);
  const activeMember = { artistId, active: true };
  const [gigs, opportunities, blocks, rules] = await Promise.all([
    // UTC padding covers local dates even when an offset changes within the window.
    db.bandEvent.findMany({ where: { artistId, type: "gig", status: { not: "cancelled" },
      startsAt: { gte: new Date(today), lt: new Date(last.getTime() + 2 * dayMs) } }, select: { startsAt: true, timezone: true } }),
    // Booking targets are stored as UTC calendar dates.
    db.bookingOpportunity.findMany({ where: { artistId,
      OR: [{ stage: { in: ["offer", "confirmed"] } }, activeHoldWhere(now, bandZone ?? "America/Chicago")],
      targetDate: { gte: first, lt: new Date(last.getTime() + dayMs) } }, select: { targetDate: true } }),
    db.memberUnavailability.findMany({ where: { artistId, bandMember: activeMember,
      startsOn: { lte: last }, endsOn: { gte: first } }, select: { startsOn: true, endsOn: true } }),
    db.memberUnavailabilityRule.findMany({ where: { artistId, bandMember: activeMember,
      startsOn: { lte: last }, OR: [{ untilOn: null }, { untilOn: { gte: first } }] }, include: timeOffInclude })
  ]);
  const occupied = new Set([
    ...gigs.map(({ startsAt, timezone }) => {
      const local = timezone?.trim();
      return eventLocalDate({ startsAt, timezone: local && isValidIanaTimeZone(local) ? local : zone });
    }),
    ...opportunities.map(({ targetDate }) => targetDate && dateOnly(targetDate))
  ]);
  const recurring = rules.map(ruleDates);
  // expandRules processes at most 400 days per call.
  for (let start = first.getTime(); recurring.length && start <= last.getTime(); start += 400 * dayMs) {
    const end = Math.min(start + 399 * dayMs, last.getTime());
    for (const block of expandRules(recurring, dateOnly(new Date(start)), dateOnly(new Date(end)))) {
      occupied.add(block.startsOn);
    }
  }
  const candidates: string[] = [];
  for (const day = new Date(first); day <= last; day.setUTCDate(day.getUTCDate() + 1)) {
    if (!weekdays.includes(day.getUTCDay())) continue;
    const date = dateOnly(day);
    if (!occupied.has(date) && !blocks.some(({ startsOn, endsOn }) => startsOn <= day && endsOn >= day)) candidates.push(date);
  }
  // A night a shared member already gave to the other band (show, hold or time off) is not open. Offers alone do not block.
  const otherBands = new Set((await sharedMemberBusy(db, artistId, candidates, now)).map((busy) => busy.date));
  return candidates.filter((date) => !otherBands.has(date)).slice(0, limit);
}

export async function profileOpenDates(db: AvailabilityDb & Pick<Prisma.TransactionClient, "managerSettings">, artistId: string,
  weekdays: readonly number[] = defaultPreferredShowDays, now: Date) {
  const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
  const dates = await bandOpenDates(db, artistId, { now, timezone: settings?.timezone ?? null, weekdays });
  return { dates, weekdays, horizonDays };
}

type CampaignWindow = { dateWindowStart: Date | null; dateWindowEnd: Date | null };

// One calendar read per band. Apply each campaign's local horizon and bounds
// before selecting six nights, even when a different campaign looks further out.
export async function campaignDateLists(db: AvailabilityDb & Pick<Prisma.TransactionClient, "managerSettings">,
  artistId: string, weekdays: readonly number[], now: Date, windows: readonly CampaignWindow[]) {
  const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
  const raw = settings?.timezone?.trim();
  const zone = raw && isValidIanaTimeZone(raw) ? raw : "UTC";
  const today = Date.parse(eventLocalDate({ startsAt: now, timezone: zone })!);
  const ranges = windows.map(window => {
    const start = window.dateWindowStart ? dateOnly(window.dateWindowStart) : null;
    const end = window.dateWindowEnd ? dateOnly(window.dateWindowEnd) : null;
    const days = end ? Math.min(400, Math.round((Date.parse(end) - today) / dayMs)) : horizonDays;
    return { start, end, days };
  });
  const days = ranges.reduce((max, range) => Math.max(max, range.days), 0);
  const dates = await bandOpenDates(db, artistId, { now, timezone: raw ?? null, weekdays, days, limit: 400 });
  return ranges.map(({ start, end, days }) => {
    const last = dateOnly(new Date(today + days * dayMs));
    const nights = dates.filter(date => (!start || date >= start) && date <= last).slice(0, 6);
    const issue = nights.length || !(start || end) ? null
      : days <= 0 ? "This campaign has no future nights."
      : !weekdays.length ? "Choose the nights your band plays first."
      : (start && start > last) || (end && end > last) ? "The calendar check does not cover the full date range yet."
      : "No preferred nights are clear in this date range.";
    return { start, end, nights, ...(issue && { issue }) };
  });
}

export async function campaignOpenDates(db: AvailabilityDb & Pick<Prisma.TransactionClient, "managerSettings">, artistId: string,
  weekdays: readonly number[], now: Date, window: CampaignWindow) {
  return (await campaignDateLists(db, artistId, weekdays, now, [window]))[0]!.nights;
}
