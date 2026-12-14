import { eventLocalDate } from "../operations/member-unavailability";

const DAY_MS = 86_400_000;
/** A run of shows longer than this is a data-entry mistake, not a week of nights to block. */
export const GIG_SPAN_MAX_NIGHTS = 7;

const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

/**
 * Every local night a gig covers: the night it starts, plus each night it runs
 * into past midnight. Ending exactly at midnight does not take the next night.
 */
export function gigNights(gig: { startsAt: Date | null; endsAt?: Date | null; timezone?: string | null }, zone: string): string[] {
  const timezone = gig.timezone?.trim() || zone;
  const start = eventLocalDate({ startsAt: gig.startsAt, timezone });
  if (!start) return [];
  const runsLater = gig.startsAt && gig.endsAt && gig.endsAt.getTime() > gig.startsAt.getTime();
  const end = runsLater ? eventLocalDate({ startsAt: new Date(gig.endsAt!.getTime() - 1), timezone }) : null;
  const nights = [start];
  for (let night = nextDay(start); end && night <= end && nights.length < GIG_SPAN_MAX_NIGHTS; night = nextDay(night)) nights.push(night);
  return nights;
}
