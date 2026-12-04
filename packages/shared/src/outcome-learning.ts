/**
 * Outcome learning: how often pitches got a reply and became a booking, by
 * template, venue type and send timing. Pure and deterministic. Small groups
 * are reported as "too few to say", and a group is only called better or
 * worse than the band's overall rate when its 90% range clears that rate.
 * These numbers advise ranking; they never send or schedule anything.
 */

/** Pitches a group needs before any rate is shown. */
export const OUTCOME_MIN_PITCHES = 10;
/** Pitches a group needs before it can be called better or worse than overall. */
export const OUTCOME_MIN_PITCHES_TO_COMPARE = 20;
/** z for a two-sided 90% range. */
const Z90 = 1.645;
/** Ranking points a clear difference is worth, either way. */
export const OUTCOME_RANK_POINTS = 5;

export type OutcomeDimension = "template" | "venue_type" | "send_day" | "send_time";

export type OutcomePitch = {
  /** A stable key for the pitch template and a short label for it. */
  templateKey: string;
  templateLabel: string;
  venueType: string;
  /** 0 = Sunday, in the band's time zone. */
  sendWeekday: number;
  /** 0–23, in the band's time zone. */
  sendHour: number;
  replied: boolean;
  booked: boolean;
};

export type OutcomeRate = {
  count: number;
  /** Null when the group is too small to show a rate. */
  rate: number | null;
  low: number | null;
  high: number | null;
  /**
   * Compared with the band's overall rate. "not_clear" means the 90% range
   * overlaps the overall rate: it did not clear the bar, which is not a claim
   * that the two are the same.
   */
  vsOverall: "above" | "below" | "not_clear" | "too_few";
};

export type OutcomeGroup = {
  dimension: OutcomeDimension;
  key: string;
  label: string;
  pitches: number;
  reply: OutcomeRate;
  booking: OutcomeRate;
  reason: string;
};

export type OutcomeLearning = {
  pitches: number;
  overall: { reply: number | null; booking: number | null };
  groups: OutcomeGroup[];
  summary: string;
};

/** Show statuses that count as a booking. Draft and hold shows do not. */
export const OUTCOME_BOOKED_EVENT_STATUSES: readonly string[] = ["confirmed", "completed"];

/**
 * Whether a pitch became a booking. A linked show decides it: only a confirmed
 * or completed show counts (a draft, a hold or a cancelled show does not, even
 * when the booking stage says confirmed). With no show yet, a confirmed stage
 * counts.
 */
export function outcomeBooked(stage: string | null | undefined, eventStatus: string | null | undefined) {
  if (eventStatus != null) return OUTCOME_BOOKED_EVENT_STATUSES.includes(eventStatus);
  return stage === "confirmed";
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pct = (value: number) => `${Math.round(value * 100)}%`;

/** Wilson score range for a proportion. */
export function wilsonRange(successes: number, count: number, z = Z90) {
  if (count <= 0) return { low: 0, high: 1 };
  const p = successes / count;
  const denom = 1 + (z * z) / count;
  const centre = (p + (z * z) / (2 * count)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / count + (z * z) / (4 * count * count))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export function sendTimeBucket(hour: number) {
  if (hour < 12) return { key: "morning", label: "Morning (before noon)" };
  if (hour < 17) return { key: "afternoon", label: "Afternoon (noon to 5)" };
  return { key: "evening", label: "Evening (after 5)" };
}

/** Venue type from booking kind and capacity. */
export function outcomeVenueType(kind: string | null, capacity: number | null) {
  const base = kind && kind !== "venue" ? kind.replace(/_/g, " ") : "venue";
  if (base !== "venue") return base;
  if (capacity === null) return "venue, size not recorded";
  if (capacity < 150) return "venue, under 150";
  if (capacity <= 500) return "venue, 150 to 500";
  return "venue, over 500";
}

function rate(successes: number, count: number, overall: number | null): OutcomeRate {
  if (count < OUTCOME_MIN_PITCHES) return { count, rate: null, low: null, high: null, vsOverall: "too_few" };
  const { low, high } = wilsonRange(successes, count);
  let vsOverall: OutcomeRate["vsOverall"] = "not_clear";
  if (count < OUTCOME_MIN_PITCHES_TO_COMPARE || overall === null) vsOverall = "too_few";
  else if (low > overall) vsOverall = "above";
  else if (high < overall) vsOverall = "below";
  return { count, rate: successes / count, low, high, vsOverall };
}

function describe(label: string, reply: OutcomeRate, booking: OutcomeRate, count: number) {
  if (reply.rate === null) return `${label}: ${count} pitch${count === 1 ? "" : "es"}, too few to say (needs ${OUTCOME_MIN_PITCHES}).`;
  const compare = (name: string, value: OutcomeRate) =>
    value.vsOverall === "above" ? `${name} clearly above your overall`
      : value.vsOverall === "below" ? `${name} clearly below your overall`
        : value.vsOverall === "not_clear" ? `${name} not clearly different from your overall`
          : `not enough to compare ${name}`;
  return `${label}: ${count} pitches, ${pct(reply.rate)} replied and ${pct(booking.rate ?? 0)} booked; ${compare("replies", reply)}, ${compare("bookings", booking)}.`;
}

export function learnOutcomes(pitches: readonly OutcomePitch[]): OutcomeLearning {
  const total = pitches.length;
  const replied = pitches.filter((pitch) => pitch.replied).length;
  const booked = pitches.filter((pitch) => pitch.booked).length;
  const overall = {
    reply: total >= OUTCOME_MIN_PITCHES ? replied / total : null,
    booking: total >= OUTCOME_MIN_PITCHES ? booked / total : null
  };
  const keyed: { dimension: OutcomeDimension; key: (pitch: OutcomePitch) => [string, string] }[] = [
    { dimension: "template", key: (pitch) => [pitch.templateKey, pitch.templateLabel] },
    { dimension: "venue_type", key: (pitch) => [pitch.venueType, pitch.venueType] },
    { dimension: "send_day", key: (pitch) => [String(pitch.sendWeekday), DAYS[pitch.sendWeekday] ?? "Unknown day"] },
    { dimension: "send_time", key: (pitch) => { const bucket = sendTimeBucket(pitch.sendHour); return [bucket.key, bucket.label]; } }
  ];
  const groups: OutcomeGroup[] = [];
  for (const { dimension, key } of keyed) {
    const buckets = new Map<string, { label: string; rows: OutcomePitch[] }>();
    for (const pitch of pitches) {
      const [id, label] = key(pitch);
      const bucket = buckets.get(id) ?? { label, rows: [] };
      bucket.rows.push(pitch);
      buckets.set(id, bucket);
    }
    for (const [id, bucket] of [...buckets.entries()].sort((a, b) => b[1].rows.length - a[1].rows.length || a[0].localeCompare(b[0]))) {
      const count = bucket.rows.length;
      const reply = rate(bucket.rows.filter((row) => row.replied).length, count, overall.reply);
      const booking = rate(bucket.rows.filter((row) => row.booked).length, count, overall.booking);
      groups.push({ dimension, key: id, label: bucket.label, pitches: count, reply, booking, reason: describe(bucket.label, reply, booking, count) });
    }
  }
  const summary = overall.reply === null
    ? `${total} pitch${total === 1 ? "" : "es"} sent so far; too few to learn from yet (needs ${OUTCOME_MIN_PITCHES}).`
    : `${total} pitches: ${pct(overall.reply)} got a reply and ${pct(overall.booking ?? 0)} became a booking.`;
  return { pitches: total, overall, groups, summary };
}

/**
 * Ranking signal for a venue type: points only when booking (else reply)
 * rate clearly differs from overall; otherwise nothing, with no claim.
 */
export function outcomeVenueTypeSignal(learning: OutcomeLearning, venueType: string): { points: number; reason: string } | null {
  const group = learning.groups.find((row) => row.dimension === "venue_type" && row.key === venueType);
  if (!group) return null;
  for (const [name, value] of [["bookings", group.booking], ["replies", group.reply]] as const) {
    if (value.vsOverall === "above") return { points: OUTCOME_RANK_POINTS, reason: `Past pitches to this kind of room (${venueType}): ${name} clearly above your overall (${group.pitches} pitches)` };
    if (value.vsOverall === "below") return { points: -OUTCOME_RANK_POINTS, reason: `Past pitches to this kind of room (${venueType}): ${name} clearly below your overall (${group.pitches} pitches)` };
  }
  return null;
}
