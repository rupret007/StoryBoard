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

/*
 * What's working: how far past pitches got, step by step (pitch, reply, hold,
 * show), for the Today card. Pure and deterministic. Every rate comes with its
 * count and a 95% range; a step with too few tries says "Not enough data yet"
 * and shows no rate. It reads results only; it never sends, drafts or ranks.
 */

/** z for a two-sided 95% range. The pitch-list ranking above keeps its 90% bar. */
export const OUTCOME_Z95 = 1.96;

/**
 * Tries a step needs before the Today card shows a rate. It is the same bar as
 * OUTCOME_MIN_PITCHES so this card and the pitch-results card agree on what is
 * enough. At 10 tries a 95% range around 50% still spans about 28 points either
 * side; at 5 it spans about 36, which says almost nothing.
 */
export const WHATS_WORKING_MIN_SAMPLE = OUTCOME_MIN_PITCHES;

export type FunnelPitch = {
  venueType: string;
  /** 0 = Sunday, in the band's time zone. */
  sendWeekday: number;
  /** 0–23, in the band's time zone. */
  sendHour: number;
  /** A real reply was recorded. */
  replied: boolean;
  /** Was on hold at some point, as recorded. */
  held: boolean;
  booked: boolean;
};

/** How far one pitch got. Each stage includes the ones before it. */
export type FunnelStage = "pitched" | "replied" | "held" | "booked";
const FUNNEL_STAGE_RANK: Record<FunnelStage, number> = { pitched: 0, replied: 1, held: 2, booked: 3 };

/**
 * The furthest stage a pitch reached. The funnel is cumulative on purpose:
 * booked implies held, and held implies replied. A show that never had a
 * recorded hold or reply still got both in practice (the venue answered and
 * the date was taken), so it counts at every earlier step. `funnelImplied`
 * reports how many earlier steps were filled in this way.
 */
export function funnelStage(row: Pick<FunnelPitch, "replied" | "held" | "booked">): FunnelStage {
  if (row.booked) return "booked";
  if (row.held) return "held";
  if (row.replied) return "replied";
  return "pitched";
}

/** Replies and holds the funnel counts because a later step was recorded without them. */
export function funnelImplied(rows: readonly Pick<FunnelPitch, "replied" | "held" | "booked">[]) {
  let replies = 0;
  let holds = 0;
  for (const row of rows) {
    const rank = FUNNEL_STAGE_RANK[funnelStage(row)];
    if (rank >= FUNNEL_STAGE_RANK.held && !row.replied) replies += 1;
    if (rank >= FUNNEL_STAGE_RANK.booked && !row.held) holds += 1;
  }
  return { replies, holds };
}

export type FunnelStepKey = "reply" | "hold" | "show" | "pitch_to_show";

export type FunnelStep = {
  key: FunnelStepKey;
  label: string;
  /** How many could take this step. */
  tries: number;
  /** Null below the minimum: no count of successes, no rate, no range. */
  reached: number | null;
  rate: number | null;
  low: number | null;
  high: number | null;
  enough: boolean;
  /**
   * Against the rest of the band for the same step (every pitch outside this
   * group), so a big group is not compared with itself. Null when not
   * compared: this group or the rest has fewer than
   * OUTCOME_MIN_PITCHES_TO_COMPARE tries.
   */
  vsOverall: "above" | "below" | "not_clear" | null;
  value: string;
  text: string;
};

export type FunnelDimension = "overall" | "venue_type" | "send_day" | "send_time";

export type FunnelGroup = {
  dimension: FunnelDimension;
  key: string;
  label: string;
  pitches: number;
  /** Pitch to reply, reply to hold, hold to show. */
  steps: FunnelStep[];
  pitchToShow: FunnelStep;
  /** Above or below the band's overall on some step and not the other way on any. */
  standout: "above" | "below" | null;
  heading: string;
};

export type WhatsWorking = {
  pitches: number;
  minSample: number;
  confidence: number;
  overall: FunnelGroup;
  byVenueType: FunnelGroup[];
  /** Only days and times with enough pitches to show a reply rate. */
  bySendDay: FunnelGroup[];
  bySendTime: FunnelGroup[];
  summary: string;
  timingNote: string;
  /**
   * Says how many replies and holds were counted only because a later step
   * was recorded. Null when none were, or when there are too few pitches to
   * show any count.
   */
  impliedNote: string | null;
  note: string;
};

const STEP_LABELS: Record<FunnelStepKey, string> = {
  reply: "Pitches that got a reply",
  hold: "Replies that became a hold",
  show: "Holds that became a show",
  pitch_to_show: "Pitches that became a show"
};

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** 95% Wilson range; exactly 0 with no successes and exactly 1 with no failures. */
export function wilsonRange95(successes: number, tries: number) {
  if (tries <= 0) return { low: 0, high: 1 };
  const { low, high } = wilsonRange(successes, tries, OUTCOME_Z95);
  return { low: successes <= 0 ? 0 : low, high: successes >= tries ? 1 : high };
}

/**
 * The rest of the band for one step: the overall counts minus this group's.
 * Null when either side is too small to compare.
 */
function restOfBand(reached: number, tries: number, overall: FunnelStep | null) {
  if (!overall?.enough || overall.reached === null) return null;
  const restTries = overall.tries - tries;
  const restReached = overall.reached - reached;
  if (tries < OUTCOME_MIN_PITCHES_TO_COMPARE || restTries < OUTCOME_MIN_PITCHES_TO_COMPARE || restReached < 0) return null;
  return restReached / restTries;
}

function funnelStep(key: FunnelStepKey, reached: number, tries: number, overall: FunnelStep | null): FunnelStep {
  const label = STEP_LABELS[key];
  if (tries < WHATS_WORKING_MIN_SAMPLE) {
    const value = `Not enough data yet (${tries} so far, needs ${WHATS_WORKING_MIN_SAMPLE})`;
    return { key, label, tries, reached: null, rate: null, low: null, high: null, enough: false, vsOverall: null, value, text: `${label}: ${value}.` };
  }
  const rate = reached / tries;
  const { low, high } = wilsonRange95(reached, tries);
  // Leave-one-out: the group's 95% range has to clear the rest of the band's rate, not an overall rate it is part of.
  const rest = restOfBand(reached, tries, overall);
  const vsOverall: FunnelStep["vsOverall"] = rest === null ? null : low > rest ? "above" : high < rest ? "below" : "not_clear";
  const value = `${reached} of ${tries}, ${pct(rate)} (likely ${pct(low)} to ${pct(high)})`;
  return { key, label, tries, reached, rate, low, high, enough: true, vsOverall, value, text: `${label}: ${value}.` };
}

function funnelGroup(dimension: FunnelDimension, key: string, label: string, rows: readonly FunnelPitch[], overall: FunnelGroup | null): FunnelGroup {
  const pitches = rows.length;
  // Each step counts everything that got at least that far (see funnelStage), so a later step never outnumbers an earlier one.
  const reachedAtLeast = (stage: FunnelStage) => rows.filter((row) => FUNNEL_STAGE_RANK[funnelStage(row)] >= FUNNEL_STAGE_RANK[stage]).length;
  const replied = reachedAtLeast("replied");
  const held = reachedAtLeast("held");
  const booked = reachedAtLeast("booked");
  const steps = [
    funnelStep("reply", replied, pitches, overall?.steps[0] ?? null),
    funnelStep("hold", held, replied, overall?.steps[1] ?? null),
    funnelStep("show", booked, held, overall?.steps[2] ?? null)
  ];
  const pitchToShow = funnelStep("pitch_to_show", booked, pitches, overall?.pitchToShow ?? null);
  const marks = [...steps, pitchToShow].map((step) => step.vsOverall);
  const above = marks.includes("above");
  const below = marks.includes("below");
  return {
    dimension, key, label, pitches, steps, pitchToShow,
    standout: above && !below ? "above" : below && !above ? "below" : null,
    heading: `${label} · ${plural(pitches, "pitch", "pitches")}`
  };
}

function groupBy(rows: readonly FunnelPitch[], key: (row: FunnelPitch) => [string, string]) {
  const buckets = new Map<string, { label: string; rows: FunnelPitch[] }>();
  for (const row of rows) {
    const [id, label] = key(row);
    const bucket = buckets.get(id) ?? { label, rows: [] };
    bucket.rows.push(row);
    buckets.set(id, bucket);
  }
  return [...buckets.entries()].sort((a, b) => b[1].rows.length - a[1].rows.length || a[0].localeCompare(b[0]));
}

/** The Today "What's working" snapshot for one band's sent pitches. */
export function whatsWorking(pitches: readonly FunnelPitch[]): WhatsWorking {
  const overall = funnelGroup("overall", "overall", "All pitches", pitches, null);
  const grouped = (dimension: FunnelDimension, key: (row: FunnelPitch) => [string, string]) =>
    groupBy(pitches, key).map(([id, bucket]) => funnelGroup(dimension, id, bucket.label, bucket.rows, overall));
  const byVenueType = grouped("venue_type", (row) => [row.venueType, row.venueType]);
  const bySendDay = grouped("send_day", (row) => [String(row.sendWeekday), `Sent on ${DAYS[row.sendWeekday] ?? "an unknown day"}`])
    .filter((group) => group.steps[0]?.enough);
  const bySendTime = grouped("send_time", (row) => { const bucket = sendTimeBucket(row.sendHour); return [bucket.key, `Sent in the ${bucket.label.toLowerCase()}`]; })
    .filter((group) => group.steps[0]?.enough);
  const total = pitches.length;
  const summary = overall.pitchToShow.enough
    ? `${plural(total, "pitch", "pitches")} so far. ${overall.pitchToShow.text}`
    : `Not enough data yet: ${plural(total, "pitch", "pitches")} sent so far. A rate shows after ${WHATS_WORKING_MIN_SAMPLE}.`;
  const timingNote = bySendDay.length || bySendTime.length
    ? `Days and times with fewer than ${WHATS_WORKING_MIN_SAMPLE} pitches are left out.`
    : "Not enough data yet to compare send days or times.";
  const implied = funnelImplied(pitches);
  const impliedParts = [
    ...(implied.replies ? [plural(implied.replies, "reply", "replies")] : []),
    ...(implied.holds ? [plural(implied.holds, "hold")] : [])
  ];
  const impliedNote = overall.steps[0]?.enough && impliedParts.length
    ? `Counted because the pitch went further, though not recorded: ${impliedParts.join(" and ")}.`
    : null;
  const note = `"Likely" is a 95% range: with this many pitches, the real rate is probably inside it. A step needs ${WHATS_WORKING_MIN_SAMPLE} tries before a rate is shown, and a group is only marked better or below when it has ${OUTCOME_MIN_PITCHES_TO_COMPARE} tries and its range clears the rest of your pitches. This card only reads past results; nothing here sends or drafts anything.`;
  return { pitches: total, minSample: WHATS_WORKING_MIN_SAMPLE, confidence: 0.95, overall, byVenueType, bySendDay, bySendTime, summary, timingNote, impliedNote, note };
}
