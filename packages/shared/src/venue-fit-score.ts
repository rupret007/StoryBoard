import type { VenueRebookAnswer, VenueRelationshipTier } from "./venue-relationship";

/**
 * A 0–100 venue fit score from six factors: capacity, draw, distance, genre,
 * past outcomes and relationship tier. Pure and deterministic. Each factor says
 * what it used and why it scored what it did. A factor with missing facts is
 * left out of the score (never guessed), and the score says how many it used.
 * Ranking only: nothing here contacts a venue.
 */
export const VENUE_FIT_FACTORS = ["capacity", "draw", "distance", "genre", "outcomes", "tier"] as const;
export type VenueFitFactor = (typeof VENUE_FIT_FACTORS)[number];

/** Points each factor can add. They sum to 100. */
export const VENUE_FIT_WEIGHTS: Record<VenueFitFactor, number> = {
  capacity: 20, draw: 20, distance: 15, genre: 10, outcomes: 20, tier: 15
};
/** Fewer known factors than this and no score is given. */
export const VENUE_FIT_MIN_FACTORS = 2;

export type VenueFitScoreInput = {
  capacity: number | null;
  targetCapacityMin: number | null;
  targetCapacityMax: number | null;
  typicalDraw: number | null;
  driveMinutes: number | null;
  maxDriveMinutes: number | null;
  bandGenres: readonly string[];
  venueGenres: readonly string[];
  showsPlayed: number;
  paidAsAgreed: number;
  notPaidAsAgreed: number;
  latestRebook: VenueRebookAnswer | null;
  tier: VenueRelationshipTier | null;
  /**
   * A clear venue-type difference from outcome learning (above or below the
   * band's rate). Used only when this venue has no show outcomes of its own.
   */
  learned?: { points: number; reason: string } | null;
};

export type VenueFitFactorResult = {
  factor: VenueFitFactor;
  known: boolean;
  points: number;
  max: number;
  reason: string;
};

export type VenueFitScore = {
  /** 0–100 over the known factors, or null when too few are known. */
  score: number | null;
  /** How many of the six factors had facts. */
  basedOn: number;
  factors: VenueFitFactorResult[];
  summary: string;
  inputs: VenueFitScoreInput;
};

const unknown = (factor: VenueFitFactor, reason: string): VenueFitFactorResult =>
  ({ factor, known: false, points: 0, max: VENUE_FIT_WEIGHTS[factor], reason });
const known = (factor: VenueFitFactor, share: number, reason: string): VenueFitFactorResult =>
  ({ factor, known: true, points: Math.round(VENUE_FIT_WEIGHTS[factor] * share), max: VENUE_FIT_WEIGHTS[factor], reason });

function capacityFactor(input: VenueFitScoreInput) {
  const { capacity, targetCapacityMin: min, targetCapacityMax: max } = input;
  if (capacity == null) return unknown("capacity", "Capacity not recorded");
  if (min == null && max == null) return unknown("capacity", "Your target capacity is not set");
  const low = min ?? 0;
  const high = max ?? Infinity;
  const target = min != null && max != null ? `${min}–${max}` : min != null ? `${min}+` : `up to ${max}`;
  if (capacity >= low && capacity <= high) return known("capacity", 1, `Capacity ${capacity} fits your ${target} target`);
  const near = capacity < low ? capacity >= low * 0.75 : capacity <= high * 1.25;
  return near
    ? known("capacity", 0.5, `Capacity ${capacity} is just ${capacity < low ? "under" : "over"} your ${target} target`)
    : known("capacity", 0, `Capacity ${capacity} is ${capacity < low ? "well under" : "well over"} your ${target} target`);
}

function drawFactor(input: VenueFitScoreInput) {
  const { capacity, typicalDraw: draw } = input;
  if (draw == null) return unknown("draw", "Your typical draw is not set");
  if (capacity == null || capacity <= 0) return unknown("draw", "Capacity not recorded, so draw cannot be compared");
  const ratio = draw / capacity;
  const pct = Math.round(ratio * 100);
  if (ratio >= 0.4 && ratio <= 1) return known("draw", 1, `Your draw of ${draw} fills about ${pct}% of the room`);
  if ((ratio >= 0.25 && ratio < 0.4) || (ratio > 1 && ratio <= 1.25)) {
    return known("draw", 0.5, ratio > 1 ? `Your draw of ${draw} is a bit more than the room holds` : `Your draw of ${draw} fills about ${pct}% of the room`);
  }
  return known("draw", 0, ratio > 1 ? `Your draw of ${draw} is well over what the room holds` : `Your draw of ${draw} would fill only about ${pct}% of the room`);
}

function distanceFactor(input: VenueFitScoreInput) {
  if (input.driveMinutes == null) return unknown("distance", "Drive time not recorded");
  // No band drive limit means distance is unknown: never guess a limit.
  if (input.maxDriveMinutes == null) return unknown("distance", "No drive limit set, so distance is left out");
  const limit = input.maxDriveMinutes;
  const source = "your limit";
  const minutes = input.driveMinutes;
  if (minutes <= limit / 2) return known("distance", 1, `${minutes} min drive, well inside ${source} of ${limit}`);
  if (minutes <= limit) return known("distance", 2 / 3, `${minutes} min drive, inside ${source} of ${limit}`);
  if (minutes <= limit * 1.5) return known("distance", 0.25, `${minutes} min drive, past ${source} of ${limit}`);
  return known("distance", 0, `${minutes} min drive, far past ${source} of ${limit}`);
}

function genreFactor(input: VenueFitScoreInput) {
  const norm = (list: readonly string[]) => [...new Set(list.map((value) => value.trim().toLowerCase()).filter(Boolean))];
  const band = norm(input.bandGenres);
  const venue = norm(input.venueGenres);
  if (!band.length) return unknown("genre", "Your genres are not set");
  if (!venue.length) return unknown("genre", "The venue's genres are not recorded");
  const shared = band.filter((genre) => venue.includes(genre)).sort();
  return shared.length
    ? known("genre", 1, `Shared genre: ${shared.join(", ")}`)
    : known("genre", 0, "No shared genre with this venue");
}

function hasLocalOutcomes(input: VenueFitScoreInput) {
  return input.showsPlayed > 0 || input.paidAsAgreed + input.notPaidAsAgreed > 0 || input.latestRebook != null;
}

function outcomesFactor(input: VenueFitScoreInput) {
  const { showsPlayed, paidAsAgreed, notPaidAsAgreed, latestRebook, learned } = input;
  if (!hasLocalOutcomes(input)) {
    if (learned && learned.points > 0) return known("outcomes", 1, learned.reason);
    if (learned && learned.points < 0) return known("outcomes", 0, learned.reason);
    return unknown("outcomes", "No past shows here yet");
  }
  if (notPaidAsAgreed > 0) {
    return known("outcomes", 0.25, `Not paid as agreed ${notPaidAsAgreed} time${notPaidAsAgreed === 1 ? "" : "s"} here`);
  }
  if (latestRebook === "yes") return known("outcomes", 1, "Last show here: you would rebook");
  if (latestRebook === "no") return known("outcomes", 0, "Last show here: you would not rebook");
  if (latestRebook === "maybe") return known("outcomes", 0.6, "Last show here: maybe rebook");
  return paidAsAgreed > 0
    ? known("outcomes", 0.7, `Played here before and paid as agreed ${paidAsAgreed} time${paidAsAgreed === 1 ? "" : "s"}`)
    : known("outcomes", 0.5, `Played here ${showsPlayed} time${showsPlayed === 1 ? "" : "s"}; no outcome recorded`);
}

const TIER_SHARE: Record<VenueRelationshipTier, number> = { regular: 1, warm: 0.8, new: 0.4, cold: 0 };
const TIER_TEXT: Record<VenueRelationshipTier, string> = {
  regular: "A regular room for you", warm: "Warm relationship", new: "New relationship", cold: "Relationship gone cold"
};

function tierFactor(input: VenueFitScoreInput) {
  return input.tier ? known("tier", TIER_SHARE[input.tier], TIER_TEXT[input.tier]) : unknown("tier", "Relationship tier not set");
}

export function venueFitScore(input: VenueFitScoreInput): VenueFitScore {
  const factors = [capacityFactor(input), drawFactor(input), distanceFactor(input), genreFactor(input), outcomesFactor(input), tierFactor(input)];
  const used = factors.filter((factor) => factor.known);
  const basedOn = used.length;
  const max = used.reduce((sum, factor) => sum + factor.max, 0);
  const points = used.reduce((sum, factor) => sum + factor.points, 0);
  const score = basedOn >= VENUE_FIT_MIN_FACTORS && max > 0 ? Math.round((points / max) * 100) : null;
  const summary = score == null
    ? `Not enough facts for a fit score (${basedOn} of ${factors.length} factors known)`
    : `Fit score ${score}/100 from ${basedOn} of ${factors.length} factors`;
  const echoed: VenueFitScoreInput = { ...input, bandGenres: [...input.bandGenres], venueGenres: [...input.venueGenres] };
  if (input.learned) echoed.learned = { ...input.learned };
  return { score, basedOn, factors, summary, inputs: echoed };
}
