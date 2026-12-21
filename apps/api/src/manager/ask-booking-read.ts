import {
  bandToday,
  bookingStageLabel,
  bookingStageNextAction,
  bookingStages,
  describeBookingTarget,
  describeTaskDueDate,
  holdState,
  scrubCopiedField,
  type BookingStageValue,
  type HoldState
} from "@storyboard/shared";

const BOOKING_HREF = "/booking";
const PIPELINE_CAP = 500;
const HOLD_CAP = 100;
const HOLD_SHOWN = 8;

export type BookingPipelineDeal = {
  id: string;
  artistId?: string | null;
  title?: string | null;
  stage?: string | null;
  targetDate?: Date | string | null;
  venue?: { artistId?: string | null; name?: string | null; city?: string | null } | null;
};

export type HoldReadRow = {
  id: string;
  artistId?: string | null;
  title?: string | null;
  stage?: string | null;
  targetDate?: Date | string | null;
  holdExpiresOn?: Date | string | null;
  venue?: { artistId?: string | null; name?: string | null } | null;
};

export type BookingRead = {
  answer: string;
  summary: string;
  total: number;
  href: string;
};

const HOLD_STATUS: Record<HoldState, string> = {
  active: "Held",
  expiring: "Ends soon",
  no_expiry: "No last day",
  expired: "expired - ran out"
};

function rowsOf<T>(rows: readonly T[] | null | undefined): T[] {
  return Array.isArray(rows) ? rows.filter((row): row is T => Boolean(row)) : [];
}

function isInstant(value: unknown): value is Date {
  return Object.prototype.toString.call(value) === "[object Date]";
}

function parseInstant(value: Date | string | null | undefined): Date | null {
  if (isInstant(value)) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (day) {
    const year = Number(day[1]);
    const month = Number(day[2]);
    const date = Number(day[3]);
    const utc = new Date(Date.UTC(year, month - 1, date));
    if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date) return null;
    return utc;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

/** UTC calendar day, matching `describeTaskDueDate`. */
function utcDayKey(value: Date | string | null | undefined): string | null {
  const instant = parseInstant(value);
  if (!instant) return null;
  const month = String(instant.getUTCMonth() + 1).padStart(2, "0");
  const day = String(instant.getUTCDate()).padStart(2, "0");
  return `${instant.getUTCFullYear()}-${month}-${day}`;
}

function stageOf(stage: string | null | undefined): BookingStageValue {
  return (bookingStages as readonly string[]).includes(stage ?? "") ? stage as BookingStageValue : "target";
}

/** Label the stored calendar day against the band's local today. */
function dateLabel(value: Date | string | null | undefined, today: string): string | null {
  const key = utcDayKey(value);
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const described = describeTaskDueDate(`${key}T12:00:00.000Z`, new Date(`${today}T12:00:00.000Z`));
  if (!described) return null;
  const flag = described.timing === "past" ? " (passed)" : described.timing === "today" ? " (today)" : "";
  return `${described.label}${flag}`;
}

function venuePlace(row: BookingPipelineDeal): string {
  const venue = row.venue;
  if (!venue || !row.artistId || venue.artistId !== row.artistId) return "";
  const name = scrubCopiedField(venue.name);
  const city = scrubCopiedField(venue.city);
  const place = [name, city].filter(Boolean).join(", ");
  return place ? ` at ${place}` : "";
}

function dealLine(row: BookingPipelineDeal, now: Date): string {
  const stage = stageOf(row.stage);
  const title = scrubCopiedField(row.title) || "Deal";
  const target = describeBookingTarget({ targetDate: row.targetDate ?? null, stage, now });
  const when = `${target.label}${target.note ? ` - ${target.note}` : ""}`;
  const next = scrubCopiedField(bookingStageNextAction(stage).nextAction);
  return `• ${title}${venuePlace(row)} - ${bookingStageLabel(stage)} - ${when} - ${next}`;
}

/** Stage counts and the three most urgent open deals. Other bands stay out. Nothing is sent. */
export function presentBookingPipelineRead(
  artistId: string,
  rows: readonly BookingPipelineDeal[] | null | undefined,
  now: Date
): BookingRead {
  const own = rowsOf(rows).filter((row) => row.artistId === artistId);
  if (!own.length) {
    return {
      answer: "This band has no deals in the booking pipeline.\nOpen booking at /booking.",
      summary: "No deals",
      total: 0,
      href: BOOKING_HREF
    };
  }
  const capped = own.length > PIPELINE_CAP;
  const counted = capped ? own.slice(0, PIPELINE_CAP) : own;
  const counts = Object.fromEntries(bookingStages.map((stage) => [stage, 0])) as Record<BookingStageValue, number>;
  for (const row of counted) counts[stageOf(row.stage)] += 1;
  const next = [...counted]
    .filter((row) => stageOf(row.stage) !== "closed")
    .sort((left, right) => compareDeals(left, right, now))
    .slice(0, 3);
  const totalLabel = capped ? `At least ${PIPELINE_CAP} deals` : `${counted.length} ${counted.length === 1 ? "deal" : "deals"}`;
  const stages = bookingStages.map((stage) => `${bookingStageLabel(stage)} ${counts[stage]}`).join(", ");
  const answer = [
    `Booking pipeline: ${totalLabel}.`,
    `${stages}.`,
    next.length ? "Next:" : "No open next step is recorded.",
    ...next.map((row) => dealLine(row, now)),
    "Open booking at /booking."
  ].join("\n");
  return { answer, summary: totalLabel, total: capped ? PIPELINE_CAP : counted.length, href: BOOKING_HREF };
}

function compareDeals(left: BookingPipelineDeal, right: BookingPipelineDeal, now: Date) {
  const rank = (row: BookingPipelineDeal) => {
    const stage = stageOf(row.stage);
    const target = describeBookingTarget({ targetDate: row.targetDate ?? null, stage, now });
    const timing = target.timing === "past" ? 0 : target.timing === "today" ? 1 : target.timing === "upcoming" ? 2 : 3;
    const time = parseInstant(row.targetDate)?.getTime() ?? Number.POSITIVE_INFINITY;
    return { confirmed: stage === "confirmed" ? 1 : 0, timing, hold: stage === "hold" ? 0 : 1, time };
  };
  const a = rank(left);
  const b = rank(right);
  if (a.confirmed !== b.confirmed) return a.confirmed - b.confirmed;
  if (a.timing !== b.timing) return a.timing - b.timing;
  if (a.hold !== b.hold) return a.hold - b.hold;
  if (a.time !== b.time) return a.time - b.time;
  return left.id.localeCompare(right.id);
}

type ListedHold = HoldReadRow & { state: HoldState };

/**
 * Holds for this band, including expired holds that still need a confirm or release.
 * "Today" is the band's local calendar day, matching the Holds panel. Nothing is sent.
 */
export function presentHoldsRead(
  artistId: string,
  rows: readonly HoldReadRow[] | null | undefined,
  now: Date,
  timeZone = "UTC"
): BookingRead & { active: number; expiring: number; expired: number } {
  const today = bandToday(now, timeZone);
  const seen = new Set<string>();
  const listed = rowsOf(rows).flatMap((row) => {
    if (row.artistId !== artistId) return [];
    if (row.stage && row.stage !== "hold") return [];
    if (seen.has(row.id)) return [];
    seen.add(row.id);
    return [{ ...row, state: holdState(utcDayKey(row.holdExpiresOn), today) }];
  });
  const preferred = preferHolds(listed);
  if (!preferred.length) {
    return {
      answer: "This band has no active holds.\nOpen booking at /booking.",
      summary: "No active holds",
      total: 0,
      active: 0,
      expiring: 0,
      expired: 0,
      href: BOOKING_HREF
    };
  }
  const capped = preferred.length > HOLD_CAP;
  const counted = capped ? preferred.slice(0, HOLD_CAP) : preferred;
  counted.sort(compareHolds);
  const expiring = counted.filter((row) => row.state === "expiring").length;
  const expired = counted.filter((row) => row.state === "expired").length;
  const live = counted.length - expired;
  const shown = counted.slice(0, HOLD_SHOWN);
  const headline = holdsHeadline(live, expiring, expired, capped);
  const answer = [
    headline,
    ...shown.map((row) => holdLine(row, today)),
    counted.length > HOLD_SHOWN ? "Open booking at /booking for the rest." : "Open booking at /booking."
  ].join("\n");
  return {
    answer,
    summary: headline.replace(/\.$/, ""),
    total: capped ? HOLD_CAP : counted.length,
    active: live,
    expiring,
    expired,
    href: BOOKING_HREF
  };
}

/** Live holds first, then the most recently expired, so ancient rows cannot crowd them out. */
function preferHolds(rows: ListedHold[]): ListedHold[] {
  const live = rows.filter((row) => row.state !== "expired");
  const expired = rows.filter((row) => row.state === "expired").sort((left, right) => {
    const leftDay = utcDayKey(left.holdExpiresOn) ?? "0000-01-01";
    const rightDay = utcDayKey(right.holdExpiresOn) ?? "0000-01-01";
    return rightDay.localeCompare(leftDay) || left.id.localeCompare(right.id);
  });
  return [...live, ...expired];
}

function holdsHeadline(live: number, expiring: number, expired: number, capped: boolean): string {
  if (!live && expired) {
    if (capped) return `At least ${HOLD_CAP} expired holds need a decision.`;
    return `${expired} expired ${expired === 1 ? "hold needs" : "holds need"} a decision.`;
  }
  const noun = capped ? `At least ${HOLD_CAP} holds` : `${live} active ${live === 1 ? "hold" : "holds"}`;
  const soon = expiring === 0 ? "" : expiring === 1 ? " 1 ends soon." : ` ${expiring} end soon.`;
  const ran = expired === 0 ? "" : expired === 1 ? " 1 expired." : ` ${expired} expired.`;
  return `${noun}.${soon}${ran}`.replace(/[ \t]+/g, " ").trim();
}

function compareHolds(left: ListedHold, right: ListedHold) {
  const order = { expiring: 0, no_expiry: 1, active: 2, expired: 3 } as const;
  const group = order[left.state] - order[right.state];
  if (group) return group;
  const leftDay = utcDayKey(left.holdExpiresOn) ?? (left.state === "expired" ? "0000-01-01" : "9999-12-31");
  const rightDay = utcDayKey(right.holdExpiresOn) ?? (right.state === "expired" ? "0000-01-01" : "9999-12-31");
  if (left.state === "expired" && leftDay !== rightDay) return rightDay.localeCompare(leftDay);
  if (leftDay !== rightDay) return leftDay.localeCompare(rightDay);
  return left.id.localeCompare(right.id);
}

function holdLine(row: ListedHold, today: string): string {
  const title = scrubCopiedField(row.title) || "Hold";
  const venue = row.venue && row.artistId && row.venue.artistId === row.artistId ? scrubCopiedField(row.venue.name) : "";
  const name = venue ? `${title} at ${venue}` : title;
  const show = dateLabel(row.targetDate, today);
  const last = dateLabel(row.holdExpiresOn, today);
  return [
    `• ${name}`,
    HOLD_STATUS[row.state],
    show ? `show ${show}` : "show date not set",
    row.state === "no_expiry" ? null : last ? `last day ${last}` : "last day not set"
  ].filter((part): part is string => Boolean(part)).join(" - ");
}

export function festivalQuestion(value:string) {
  const match = /^(?:please )?(?:(?:find|show|list|which|what|search for|look up)(?: me| us)? )?(?:music )?festivals(?: are)? within (\d+)\s*(?:mi|miles?)(?: (?:of|from) (.{1,100}))?$/i.exec(value);
  return match ? {kind:"festivals" as const,radius:Number(match[1]),market:match[2] ?? ""} : null;
}

export function presentFestivalRead(result:import("@storyboard/shared").FestivalSearchResult, market:string) {
  const normalized = market.trim().toLowerCase();
  const city = result.homeCity?.toLowerCase();
  const matches = !normalized || ["home","our home","us",city].includes(normalized)
    || (normalized === "dfw" && ["dallas","fort worth","dallas-fort worth"].includes(city ?? "") && result.homeRegion === "TX");
  if (!matches) return "That market differs from the band profile. Confirm a starting venue in Prospects.";
  return [
    `Saved festivals within ${result.radius} miles of ${result.origin} · ${result.nearby.length} in range, ${result.unknown.length} with unknown distance.`,
    ...result.nearby.slice(0,5).map(r=>`${r.name} · ${r.miles?.toFixed(1)} mi. ${r.fit} ${r.status}`),
    result.notice
  ].join("\n");
}
