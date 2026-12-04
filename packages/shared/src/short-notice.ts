import { z } from "zod";

/**
 * A short-notice push: open nights this weekend or in the next few weeks,
 * pitched as a draft-only campaign to venues in one market. Everything waits
 * for an owner's approval; nothing here sends.
 */
export const SHORT_NOTICE_MAX_WEEKS = 8;
export const SHORT_NOTICE_MAX_VENUES = 25;

export const shortNoticeQuerySchema = z.object({
  /** Without a city the preview lists the band's markets and open nights only. */
  city: z.string().trim().min(1).max(80).optional(),
  weeks: z.coerce.number().int().min(1).max(SHORT_NOTICE_MAX_WEEKS)
}).strict();

export const shortNoticeCreateSchema = z.object({
  city: z.string().trim().min(1).max(80),
  weeks: z.number().int().min(1).max(SHORT_NOTICE_MAX_WEEKS),
  prospectIds: z.array(z.string().min(1).max(64)).min(1).max(SHORT_NOTICE_MAX_VENUES)
}).strict();
export type ShortNoticeCreateInput = z.infer<typeof shortNoticeCreateSchema>;

function addDays(day: string, days: number) {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Today through the coming Sunday (1 week), or that Sunday plus more weeks. */
export function shortNoticeWindow(today: string, weeks: number) {
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const toSunday = (7 - weekday) % 7 || 7;
  const end = addDays(today, toSunday + 7 * (Math.max(1, Math.min(SHORT_NOTICE_MAX_WEEKS, weeks)) - 1));
  return { start: today, end, days: Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000) };
}

/** Short notice needs quick follow-ups: next day for this weekend, then a little more room. */
export function shortNoticeFollowUpDays(weeks: number) {
  return weeks <= 1 ? 1 : weeks === 2 ? 2 : 3;
}

const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function shortNoticeCampaignName(city: string, dates: readonly string[]) {
  const first = dates[0];
  const last = dates.at(-1);
  if (!first || !last) return `${city} short notice`;
  return first === last ? `${city} short notice: ${dayLabel(first)}` : `${city} short notice: ${dayLabel(first)} to ${dayLabel(last)}`;
}

/** First-contact templates for a short-notice push. Plain, short and neutral. */
export const SHORT_NOTICE_SUBJECT = "Open dates soon: {{artistName}}";
export const SHORT_NOTICE_BODY = [
  "Hi {{contactName}},",
  "",
  "{{artistName}} has a few open nights coming up and we'd like to play {{prospectName}}. {{openDates}}",
  "",
  "If one of those works, or you need a fill-in or an opener on short notice, just reply here and we'll lock it in.",
  "",
  "{{bandFacts}} {{liveVideoUrl}}",
  "",
  "Thanks,",
  "{{artistName}}"
].join("\n");

export function sameMarket(a: string | null | undefined, b: string) {
  const norm = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  return Boolean(a) && norm(a!) === norm(b);
}
