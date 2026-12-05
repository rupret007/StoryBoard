/**
 * The post-show prompt on Today: after a gig, record the night, then settle,
 * then finalize. Navigate-only. It never creates a settlement, never finalizes
 * one and never closes a gig.
 */
import { afterShowFactsRecorded, type AfterShowFacts } from "./ops-after-show";
import { opsWorkspaceHref } from "./ops-next-action";
import type { ManagerTodayCandidate } from "./manager-today";

/** Gigs older than this are left to the Operations page. */
export const SETTLE_PROMPT_WINDOW_DAYS = 60;
/** A show that started this long ago is treated as over. */
export const SETTLE_PROMPT_AFTER_HOURS = 4;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export type SettlePromptEvent = AfterShowFacts & {
  id: string;
  title: string;
  status: string;
  startsAt: Date | string | null;
  venueName?: string | null;
  settlement?: { status: string } | null;
};

export type SettlePromptStep = "wrap_up" | "settle" | "finalize";

export function settlePromptStep(event: SettlePromptEvent, now: Date): SettlePromptStep | null {
  if (event.status !== "confirmed" && event.status !== "completed") return null;
  const startMs = event.startsAt instanceof Date ? event.startsAt.getTime() : event.startsAt ? Date.parse(event.startsAt) : Number.NaN;
  if (!Number.isFinite(startMs)) return null;
  const age = now.getTime() - startMs;
  if (age < SETTLE_PROMPT_AFTER_HOURS * HOUR_MS || age > SETTLE_PROMPT_WINDOW_DAYS * DAY_MS) return null;
  const settlement = event.settlement?.status ?? null;
  if (settlement === "finalized" || settlement === "voided") return null;
  if (settlement === "draft" || settlement === "ready") return "finalize";
  return afterShowFactsRecorded(event) ? "settle" : "wrap_up";
}

/** One Today item per show that still needs its wrap-up or settlement. */
export function settlePromptCandidate(event: SettlePromptEvent, now: Date): ManagerTodayCandidate | null {
  const step = settlePromptStep(event, now);
  if (!step) return null;
  const startMs = event.startsAt instanceof Date ? event.startsAt.getTime() : Date.parse(event.startsAt as string);
  const age = now.getTime() - startMs;
  const days = Math.max(0, Math.floor(age / DAY_MS));
  const where = event.venueName?.trim() ? `${event.venueName.trim()}. ` : "";
  const when = age < 12 * HOUR_MS ? "Tonight's show" : age < 36 * HOUR_MS ? "Last night's show" : `The show ${Math.round(age / DAY_MS)} days ago`;
  const money = opsWorkspaceHref({ tab: "deals", eventId: event.id, focus: "money" });
  const base = { kind: "settle_shows" as const, key: `settle_shows:${event.id}`, urgency: days };
  if (step === "wrap_up") {
    return { ...base, title: `Wrap up ${event.title}`, detail: `${where}${when}. Record the crowd, the door and how it went while it's fresh.`, href: `/operations/events/${encodeURIComponent(event.id)}` };
  }
  if (step === "settle") {
    return { ...base, title: `Settle ${event.title}`, detail: `${where}The night is recorded. Open a draft settlement to split the pay.`, href: money };
  }
  return { ...base, title: `Finalize the settlement for ${event.title}`, detail: `${where}The draft is waiting. Check the numbers, then finalize it.`, href: money };
}
