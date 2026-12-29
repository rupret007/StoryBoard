import type { EventDayOfResponse } from "@/lib/types";

/** Whether the show's own end time has passed, and whether the show is over (ended, completed or cancelled). */
export function showEnd({ event, dayOf, liveRun }: Pick<EventDayOfResponse, "event" | "dayOf" | "liveRun">) {
  const endsAt = liveRun.endsAt ?? event.curfewAt;
  const endPassed = Boolean(endsAt && new Date(dayOf.observedAt) > new Date(endsAt));
  return { endsAt, endPassed, showOver: dayOf.mode === "closed" || endPassed };
}
