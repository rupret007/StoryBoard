/**
 * Tentative holds on a date: place, extend, release, and promote (promotion is
 * "Booked it"). A hold has a last day; past it the hold is expired and a person
 * confirms or releases it. Nothing runs on a timer: state is worked out on read.
 *
 * Nothing here sends or writes to a calendar.
 */
import { z } from "zod";

/** Longest a hold may stand from today. */
export const HOLD_MAX_DAYS = 60;
/** A hold this close to its last day shows as expiring. */
export const HOLD_EXPIRING_DAYS = 3;
export const HOLD_TASK_PREFIX = "booking-hold:";
export const HOLD_CONFLICT_PREFIX = "Conflicts on that date:";

export function holdTaskKey(opportunityId: string, expiresOn: string) {
  return `${HOLD_TASK_PREFIX}${opportunityId}:${expiresOn}`;
}

export const holdPlaceSchema = z.object({
  date: z.iso.date(),
  expiresOn: z.iso.date(),
  /** The person checked the listed conflicts and wants the hold anyway. */
  acknowledgeConflicts: z.boolean().optional(),
  note: z.string().trim().min(1).max(500).optional()
}).strict().refine((value) => value.expiresOn <= value.date, { message: "A hold has to end on or before the show date", path: ["expiresOn"] });
export type HoldPlaceInput = z.infer<typeof holdPlaceSchema>;

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00.000Z`) / DAY_MS;

/** Today's calendar date in the band's zone, YYYY-MM-DD. */
export function bandToday(now: Date, timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
    const get = (type: string) => parts.find((part) => part.type === type)?.value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Why a hold cannot end on this day, or null when it can. */
export function holdExpiryProblem(expiresOn: string, today: string) {
  const days = dayNumber(expiresOn) - dayNumber(today);
  if (days < 0) return "The hold has to end today or later.";
  if (days > HOLD_MAX_DAYS) return `A hold can stand for at most ${HOLD_MAX_DAYS} days. Pick an earlier last day.`;
  return null;
}

export type HoldState = "active" | "expiring" | "expired" | "no_expiry";

export function holdState(expiresOn: string | null, today: string): HoldState {
  if (!expiresOn) return "no_expiry";
  const days = dayNumber(expiresOn) - dayNumber(today);
  if (days < 0) return "expired";
  return days <= HOLD_EXPIRING_DAYS ? "expiring" : "active";
}

export function holdNextStep(state: HoldState, expiresOn: string | null, today: string) {
  if (state === "expired") return "This hold has run out. Review and confirm show, or release the date.";
  if (state === "no_expiry") return "This hold has no last day. Set one so the date is not held forever.";
  const days = dayNumber(expiresOn!) - dayNumber(today);
  if (state === "expiring") return days === 0 ? "The hold ends today. Review and confirm show, or release it." : `The hold ends in ${days} day${days === 1 ? "" : "s"}. Review and confirm show, or release it.`;
  return "Held. Review and confirm show when the venue says yes, or release it.";
}

export type HoldConflict = { kind: "show" | "hold" | "offer" | "time_off" | "travel"; label: string };

/** Conflicts that stop a hold until a person says to go ahead. Other offers on the day are shown, not blocking. */
export function blockingHoldConflicts(conflicts: HoldConflict[]) {
  return conflicts.filter((conflict) => conflict.kind !== "offer");
}

export function holdConflictMessage(conflicts: HoldConflict[]) {
  return `${HOLD_CONFLICT_PREFIX} ${conflicts.map((conflict) => conflict.label).join("; ")}. Check with the band, then hold anyway if it still works.`;
}
