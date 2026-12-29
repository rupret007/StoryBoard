/**
 * Weekly manager report: what happened in the last 7 days, what is next,
 * the 3 things that need you (each linked to the draft or record), and
 * venues to park until next season. Pure helpers. Nothing here sends.
 */
import { z } from "zod";
import { bandToday, holdState, type HoldState } from "./booking-holds";
import { BOOKING_MAX_FOLLOW_UPS, followUpStopReason, type FollowUpCandidate } from "./booking-cadence";
import { programmingMonthNames, programmingWindow } from "./venue-season";
import { dateTimeLocalToIso, isValidIanaTimeZone } from "./zoned-date-time";

export const WEEKLY_REPORT_VERSION = "weekly_manager_report_v1";
export const WEEKLY_REPORT_WINDOW_DAYS = 7;
export const WEEKLY_REPORT_UPCOMING_DAYS = 30;
export const WEEKLY_REPORT_NEEDS_YOU = 3;
export const WEEKLY_REPORT_LIST_LIMIT = 8;
export const WEEKLY_REPORT_SOURCE_PREFIX = "weekly-report:";
export const WEEKLY_REPORT_PARK_DEFAULT_DAYS = 90;

const DAY_MS = 86_400_000;

export const WEEKLY_REPORT_REPLY_INTENTS = [
  "interested",
  "offer",
  "needs_info",
  "decline",
  "out_of_office",
  "unknown"
] as const;
export type WeeklyReportReplyIntent = (typeof WEEKLY_REPORT_REPLY_INTENTS)[number];

export const weeklyReportEmailDraftSchema = z
  .object({
    scope: z.enum(["band", "combined"]).optional()
  })
  .strict();
export type WeeklyReportEmailDraftInput = z.infer<typeof weeklyReportEmailDraftSchema>;

export type WeeklyReportLink = {
  id: string;
  title: string;
  href: string;
  detail?: string;
};

export type WeeklyReportNeedsYou = {
  key: string;
  kind: string;
  title: string;
  detail: string;
  href: string;
  artistName?: string;
};

export type WeeklyReportStopDoing = {
  venueId: string | null;
  venueName: string;
  href: string;
  detail: string;
  rePitchOn: string;
  artistName?: string;
};

export type WeeklyReportCounts = {
  pitchesSent: number;
  replies: Record<WeeklyReportReplyIntent, number>;
  holdsPlaced: number;
  holdsExpiring: number;
  holdsLapsed: number;
  offers: number;
  confirmedShows: number;
  followUpsPrepared: number;
  approvalsWaiting: number;
  dealsAccepted: number;
  settlementsFinalized: number;
  unpaidMemberShares: number;
};

export type WeeklyManagerReport = {
  version: typeof WEEKLY_REPORT_VERSION;
  artistId: string;
  artistName: string;
  weekStart: string;
  weekEnd: string;
  zone: string;
  generatedAt: string;
  summary: string;
  summarySource: "deterministic" | "manager_ai";
  counts: WeeklyReportCounts;
  lists: {
    pitchesSent: WeeklyReportLink[];
    replies: WeeklyReportLink[];
    holdsPlaced: WeeklyReportLink[];
    holdsExpiring: WeeklyReportLink[];
    holdsLapsed: WeeklyReportLink[];
    offers: WeeklyReportLink[];
    confirmedShows: WeeklyReportLink[];
    followUpsPrepared: WeeklyReportLink[];
    approvalsWaiting: WeeklyReportLink[];
    upcomingAdvance: WeeklyReportLink[];
    dealsAccepted: WeeklyReportLink[];
    settlementsFinalized: WeeklyReportLink[];
    unpaidMemberShares: WeeklyReportLink[];
  };
  needsYou: WeeklyReportNeedsYou[];
  stopDoing: WeeklyReportStopDoing[];
  canEmailDraft: boolean;
};

export type CombinedWeeklyReport = {
  version: typeof WEEKLY_REPORT_VERSION;
  weekStart: string;
  weekEnd: string;
  generatedAt: string;
  bandNames: string[];
  summary: string;
  summarySource: "deterministic";
  counts: WeeklyReportCounts;
  needsYou: WeeklyReportNeedsYou[];
  stopDoing: WeeklyReportStopDoing[];
  bands: { artistId: string; artistName: string; counts: WeeklyReportCounts }[];
};

export function emptyWeeklyReportCounts(): WeeklyReportCounts {
  return {
    pitchesSent: 0,
    replies: { interested: 0, offer: 0, needs_info: 0, decline: 0, out_of_office: 0, unknown: 0 },
    holdsPlaced: 0,
    holdsExpiring: 0,
    holdsLapsed: 0,
    offers: 0,
    confirmedShows: 0,
    followUpsPrepared: 0,
    approvalsWaiting: 0,
    dealsAccepted: 0,
    settlementsFinalized: 0,
    unpaidMemberShares: 0
  };
}

function calendarDayStart(day: string, zone: string) {
  const midnight = dateTimeLocalToIso(`${day}T00:00`, zone);
  if (midnight.ok) return new Date(midnight.value);

  // Some zones skip or repeat midnight. Find the first instant on or after the date.
  const utcMidnight = Date.parse(`${day}T00:00:00.000Z`);
  let before = utcMidnight - DAY_MS;
  let after = utcMidnight + DAY_MS;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (bandToday(new Date(middle), zone) < day) before = middle;
    else after = middle;
  }
  return new Date(after);
}

export function weeklyReportWindow(now: Date, zone: string) {
  const timeZone = isValidIanaTimeZone(zone) ? zone.trim() : "UTC";
  const weekEnd = bandToday(now, timeZone);
  const utcDay = Date.parse(`${weekEnd}T00:00:00.000Z`);
  const weekStart = new Date(utcDay - (WEEKLY_REPORT_WINDOW_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  const nextDay = new Date(utcDay + DAY_MS).toISOString().slice(0, 10);
  const since = calendarDayStart(weekStart, timeZone);
  const until = calendarDayStart(nextDay, timeZone);
  const upcomingUntil = new Date(now.getTime() + WEEKLY_REPORT_UPCOMING_DAYS * DAY_MS);
  return { weekStart, weekEnd, since, until, upcomingUntil };
}

export function weeklyReportSourceKey(weekStart: string, scope: "band" | "combined" = "band") {
  return `${WEEKLY_REPORT_SOURCE_PREFIX}${scope}:${weekStart}`;
}

export function capWeeklyReportList<T>(items: readonly T[], limit = WEEKLY_REPORT_LIST_LIMIT): T[] {
  return items.slice(0, Math.max(0, limit));
}

/** Top 3 from an already-ranked Today list. Does not re-rank. */
export function pickWeeklyNeedsYou(
  items: readonly { key: string; kind: string; title: string; detail: string; href: string; artistName?: string }[],
  artistName?: string
): WeeklyReportNeedsYou[] {
  return items.slice(0, WEEKLY_REPORT_NEEDS_YOU).map((item) => {
    const name = item.artistName ?? artistName;
    const picked: WeeklyReportNeedsYou = {
      key: item.key,
      kind: item.kind,
      title: item.title,
      detail: item.detail,
      href: item.href
    };
    if (name) picked.artistName = name;
    return picked;
  });
}

export function normalizeWeeklyReplyIntent(intent: string | null | undefined): WeeklyReportReplyIntent {
  if (intent && (WEEKLY_REPORT_REPLY_INTENTS as readonly string[]).includes(intent)) {
    return intent as WeeklyReportReplyIntent;
  }
  return "unknown";
}

export type WeeklyAdvanceEvent = {
  id: string;
  title: string;
  address?: string | null;
  loadInAt?: Date | string | null;
  soundcheckAt?: Date | string | null;
  setAt?: Date | string | null;
  contactId?: string | null;
  venueName?: string | null;
  locationName?: string | null;
  advancePacketStatus?: string | null;
  advanceTaskCount?: number;
  openAdvanceTaskCount?: number;
};

/**
 * Facts still missing for an upcoming show's advance. Empty when the checklist and packet are in place.
 * Uses the titles of the readiness box (`event-readiness.ts`), so the report and the show say the same thing.
 */
export function weeklyAdvanceGaps(event: WeeklyAdvanceEvent): string[] {
  const gaps: string[] = [];
  const hasPacket = Boolean(event.advancePacketStatus);
  const hasChecklist = (event.advanceTaskCount ?? 0) > 0;
  const openJobs = event.openAdvanceTaskCount ?? 0;
  if (!hasPacket && !hasChecklist) gaps.push("No advance checklist yet");
  if (openJobs > 0) gaps.push(`${openJobs} advance ${openJobs === 1 ? "job" : "jobs"} still to do`);
  if (!event.venueName?.trim() && !event.locationName?.trim() && !event.address?.trim()) gaps.push("No venue yet");
  if (!event.setAt) gaps.push("No set time yet");
  if (!event.loadInAt) gaps.push(event.soundcheckAt ? "No load-in time yet" : "No arrival times yet");
  if (!event.contactId) gaps.push("No show-day contact yet");
  return gaps;
}

export function weeklyAdvanceHref(eventId: string) {
  return `/operations/events/${encodeURIComponent(eventId)}`;
}

/**
 * Calendar day to re-pitch a venue that finished the cadence with no reply.
 * Uses saved programming months when present; otherwise 90 days out.
 */
export function parkUntilDate(now: Date, zone: string, programmingMonths: readonly number[] = []): string {
  const today = bandToday(now, zone);
  const window = programmingWindow(programmingMonths, now, zone);
  if (window.nextOpenMonth && window.monthsUntil != null) {
    const skipCurrentSeason = window.state === "open_now" ? 12 : window.monthsUntil;
    return firstOfMonth(today, skipCurrentSeason);
  }
  return bandToday(new Date(now.getTime() + WEEKLY_REPORT_PARK_DEFAULT_DAYS * DAY_MS), zone);
}

function firstOfMonth(today: string, monthsUntil: number): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const total = month - 1 + Math.max(0, monthsUntil);
  const y = year + Math.floor(total / 12);
  const m = (total % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}-01`;
}

export type ParkVenueInput = {
  venueId?: string | null;
  venueName: string;
  programmingMonths?: readonly number[];
  now: Date;
  zone: string;
};

export function parkVenueSuggestion(input: ParkVenueInput): WeeklyReportStopDoing {
  const rePitchOn = parkUntilDate(input.now, input.zone, input.programmingMonths ?? []);
  const month = programmingMonthNames[Number(rePitchOn.slice(5, 7)) - 1] ?? rePitchOn.slice(5, 7);
  const year = rePitchOn.slice(0, 4);
  const name = input.venueName.trim() || "This venue";
  return {
    venueId: input.venueId ?? null,
    venueName: name,
    href: input.venueId ? `/venues` : "/venues",
    detail: `Never answered after both follow-ups. Park until ${month} ${year}, then re-pitch on ${rePitchOn}.`,
    rePitchOn
  };
}

/** A pitched venue that used the full cadence and never wrote back. */
export function cadenceExhaustedWithoutReply(candidate: FollowUpCandidate): boolean {
  return followUpStopReason(candidate) === "sequence_complete" && candidate.followUpCount >= BOOKING_MAX_FOLLOW_UPS;
}

export function classifyWeeklyHold(expiresOn: string | null, today: string): HoldState {
  return holdState(expiresOn, today);
}

function countLine(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function replySummary(replies: WeeklyReportCounts["replies"]): string {
  const parts = WEEKLY_REPORT_REPLY_INTENTS
    .filter((intent) => replies[intent] > 0)
    .map((intent) => `${replies[intent]} ${intent.replaceAll("_", " ")}`);
  return parts.length ? parts.join(", ") : "none";
}

/** One short paragraph from the numbers. Never invents work. */
export function formatWeeklyReportParagraph(input: {
  artistName: string;
  counts: WeeklyReportCounts;
  needsYou: readonly WeeklyReportNeedsYou[];
  stopDoing: readonly WeeklyReportStopDoing[];
  upcomingAdvance: number;
}): string {
  const { counts } = input;
  const needs = input.needsYou.length
    ? input.needsYou.map((item) => item.title).join("; ")
    : "nothing waiting on you";
  const park = input.stopDoing.length
    ? ` Park ${countLine(input.stopDoing.length, "venue")} that never answered.`
    : "";
  const advance = input.upcomingAdvance
    ? ` ${countLine(input.upcomingAdvance, "upcoming show")} still missing advance facts.`
    : "";
  return (
    `This week ${input.artistName} sent ${countLine(counts.pitchesSent, "pitch")}, ` +
    `heard ${countLine(Object.values(counts.replies).reduce((sum, value) => sum + value, 0), "reply")} ` +
    `(${replySummary(counts.replies)}), placed ${countLine(counts.holdsPlaced, "hold")}, ` +
    `and confirmed ${countLine(counts.confirmedShows, "show")}. ` +
    `${countLine(counts.approvalsWaiting, "approval")} waiting. ` +
    `Needs you: ${needs}.${park}${advance}`
  );
}

export function addWeeklyReportCounts(left: WeeklyReportCounts, right: WeeklyReportCounts): WeeklyReportCounts {
  const replies = emptyWeeklyReportCounts().replies;
  for (const intent of WEEKLY_REPORT_REPLY_INTENTS) {
    replies[intent] = left.replies[intent] + right.replies[intent];
  }
  return {
    pitchesSent: left.pitchesSent + right.pitchesSent,
    replies,
    holdsPlaced: left.holdsPlaced + right.holdsPlaced,
    holdsExpiring: left.holdsExpiring + right.holdsExpiring,
    holdsLapsed: left.holdsLapsed + right.holdsLapsed,
    offers: left.offers + right.offers,
    confirmedShows: left.confirmedShows + right.confirmedShows,
    followUpsPrepared: left.followUpsPrepared + right.followUpsPrepared,
    approvalsWaiting: left.approvalsWaiting + right.approvalsWaiting,
    dealsAccepted: left.dealsAccepted + right.dealsAccepted,
    settlementsFinalized: left.settlementsFinalized + right.settlementsFinalized,
    unpaidMemberShares: left.unpaidMemberShares + right.unpaidMemberShares
  };
}

export function combineWeeklyReports(reports: readonly WeeklyManagerReport[], now = new Date()): CombinedWeeklyReport | null {
  if (reports.length < 2) return null;
  const sorted = [...reports].sort((a, b) => a.artistName.localeCompare(b.artistName) || a.artistId.localeCompare(b.artistId));
  const counts = sorted.reduce((sum, report) => addWeeklyReportCounts(sum, report.counts), emptyWeeklyReportCounts());
  const labeledNeeds = pickWeeklyNeedsYou(
    sorted.flatMap((report) =>
      report.needsYou.map((item) => ({
        ...item,
        artistName: report.artistName,
        title: `${report.artistName}: ${item.title}`
      }))
    )
  );
  const stopDoing = sorted.flatMap((report) =>
    report.stopDoing.map((row) => ({ ...row, artistName: report.artistName }))
  );
  const upcomingAdvance = sorted.reduce((sum, report) => sum + report.lists.upcomingAdvance.length, 0);
  const bandNames = sorted.map((report) => report.artistName);
  return {
    version: WEEKLY_REPORT_VERSION,
    weekStart: sorted[0]!.weekStart,
    weekEnd: sorted[0]!.weekEnd,
    generatedAt: now.toISOString(),
    bandNames,
    summary: formatWeeklyReportParagraph({
      artistName: bandNames.join(" and "),
      counts,
      needsYou: labeledNeeds,
      stopDoing,
      upcomingAdvance
    }),
    summarySource: "deterministic",
    counts,
    needsYou: labeledNeeds,
    stopDoing,
    bands: sorted.map((report) => ({ artistId: report.artistId, artistName: report.artistName, counts: report.counts }))
  };
}

function linkLines(title: string, rows: readonly WeeklyReportLink[]): string[] {
  if (!rows.length) return [`${title}: none.`];
  return [`${title}:`, ...rows.map((row) => `- ${row.title}${row.detail ? ` - ${row.detail}` : ""}`)];
}

/** Plain-text body for an owner-only approval email draft. Never sent from here. */
export function formatWeeklyReportEmail(
  report: WeeklyManagerReport,
  combined?: CombinedWeeklyReport | null
): { subject: string; body: string } {
  const focus = combined ?? null;
  const name = focus ? focus.bandNames.join(" and ") : report.artistName;
  const subject = `Weekly manager report - ${name} (${report.weekStart} to ${report.weekEnd})`;
  const counts = focus?.counts ?? report.counts;
  const needs = focus?.needsYou ?? report.needsYou;
  const stop = focus?.stopDoing ?? report.stopDoing;
  const summary = focus?.summary ?? report.summary;
  const body = [
    summary,
    "",
    `What I did (${report.weekStart} to ${report.weekEnd})`,
    `- Pitches sent: ${counts.pitchesSent}`,
    `- Replies: ${replySummary(counts.replies)}`,
    `- Holds placed / expiring / lapsed: ${counts.holdsPlaced} / ${counts.holdsExpiring} / ${counts.holdsLapsed}`,
    `- Offers: ${counts.offers}`,
    `- Confirmed shows: ${counts.confirmedShows}`,
    `- Follow-ups prepared: ${counts.followUpsPrepared}`,
    `- Approvals waiting: ${counts.approvalsWaiting}`,
    `- Deals accepted: ${counts.dealsAccepted}`,
    `- Settlements finalized: ${counts.settlementsFinalized}`,
    `- Unpaid member shares: ${counts.unpaidMemberShares}`,
    "",
    "3 things that need you",
    ...(needs.length ? needs.map((item, index) => `${index + 1}. ${item.title} - ${item.detail} (${item.href})`) : ["Nothing waiting on you."]),
    "",
    "What to stop doing",
    ...(stop.length ? stop.map((row) => `- ${row.venueName}: ${row.detail}`) : ["No venues finished the cadence without a reply."]),
    "",
    ...linkLines("Upcoming shows missing advance", report.lists.upcomingAdvance),
    "",
    "This is a BandDuder draft for you to review in Approvals. Nothing was sent."
  ].join("\n");
  return { subject, body };
}
