import { bookingStageLabel } from "./booking-stage-labels";
import { regionMatch } from "./region-match";
import type { VenueFitScore } from "./venue-fit-score";
import type { VenueRelationshipTier } from "./venue-relationship";

/** "Pitch these 10": a ranked, explained list of venues to approach next. Ranking only; nothing here contacts anyone. */
export const VENUE_TARGET_LIMIT = 10;
/** A venue contacted this recently is left alone. */
export const VENUE_TARGET_RECENT_DAYS = 30;

export type VenueTargetFitLevel = "strong" | "possible" | "weak" | "unknown";
export type VenueTargetSeason = "open_now" | "opens_soon" | "closed" | "unknown";
export type VenueContactPath = "email" | "web_form" | "call";

export type VenueTargetInput = {
  venueId: string;
  name: string;
  city: string;
  region: string | null;
  fitLevel: VenueTargetFitLevel;
  /** The band's own 0–100 rating, if recorded. */
  fitScore: number | null;
  tier: VenueRelationshipTier | null;
  doNotContact: boolean;
  hasEmail: boolean;
  hasWebsite: boolean;
  /** YYYY-MM-DD in the band's zone, or null if never contacted. */
  lastContactedOn: string | null;
  /** Stage of an open opportunity past `target`, if any. */
  activeStage: string | null;
  season: VenueTargetSeason;
  driveMinutes: number | null;
  /** What past pitches to this kind of room say, only when the difference is clear. */
  learned?: { points: number; reason: string } | null;
  /** The computed six-factor fit score, when the service has it. */
  computedFit?: VenueFitScore | null;
};

/** Only rules the band has set are checked. */
export type VenueTargetRules = { maxDriveMinutes: number | null; regions: string[] };

export type VenueTarget = {
  venueId: string;
  name: string;
  city: string;
  score: number;
  contactPath: VenueContactPath;
  tier: VenueRelationshipTier | null;
  lastContactedOn: string | null;
  reasons: string[];
  ruleWarnings: string[];
  /** The six-factor fit score with each factor's reason, or null. */
  fit: VenueFitScore | null;
};

export type VenueTargetExclusion = { venueId: string; name: string; reason: string };

export type VenueTargetList = { pitch: VenueTarget[]; callLane: VenueTarget[]; excluded: VenueTargetExclusion[] };

const FIT_POINTS: Record<VenueTargetFitLevel, number> = { strong: 40, possible: 25, unknown: 15, weak: 5 };
const FIT_TEXT: Record<VenueTargetFitLevel, string> = {
  strong: "Strong fit", possible: "Possible fit", unknown: "Fit not known yet", weak: "Weak fit"
};
const TIER_POINTS: Record<VenueRelationshipTier, number> = { regular: 15, warm: 12, new: 5, cold: -10 };
const TIER_TEXT: Record<VenueRelationshipTier, string> = {
  regular: "A regular room for you", warm: "Warm relationship", new: "New to you", cold: "Gone cold"
};
const SEASON_POINTS: Record<VenueTargetSeason, number> = { open_now: 10, opens_soon: 6, unknown: 0, closed: -10 };
const IN_PROGRESS = new Set(["outreach", "conversation", "nurture", "offer", "hold", "confirmed"]);
const DAY_MS = 86_400_000;

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS);
}

/**
 * Rank venues to approach next. Do-not-contact venues, venues already in a
 * conversation, and venues contacted in the last 30 days are left out, each
 * with a reason. Rule warnings push a venue down but never hide it: a person
 * decides. Venues without a booking email go to the call / web-form lane.
 */
export function rankVenueTargets(inputs: readonly VenueTargetInput[], rules: VenueTargetRules, today: string): VenueTargetList {
  const excluded: VenueTargetExclusion[] = [];
  const ranked: VenueTarget[] = [];

  for (const venue of inputs) {
    if (venue.doNotContact) { excluded.push({ venueId: venue.venueId, name: venue.name, reason: "Marked do not contact" }); continue; }
    if (venue.activeStage && IN_PROGRESS.has(venue.activeStage)) {
      excluded.push({ venueId: venue.venueId, name: venue.name, reason: `Already in progress (${bookingStageLabel(venue.activeStage)})` });
      continue;
    }
    const since = venue.lastContactedOn ? daysBetween(venue.lastContactedOn, today) : null;
    if (since !== null && since < VENUE_TARGET_RECENT_DAYS) {
      excluded.push({ venueId: venue.venueId, name: venue.name, reason: `Contacted ${since} day${since === 1 ? "" : "s"} ago` });
      continue;
    }

    const reasons: string[] = [FIT_TEXT[venue.fitLevel]];
    let score = FIT_POINTS[venue.fitLevel];
    if (venue.fitScore !== null) {
      const rating = Math.max(0, Math.min(100, venue.fitScore));
      score += Math.round(rating / 10);
      reasons.push(`Your rating ${rating}/100`);
    }
    const fit = venue.computedFit ?? null;
    if (fit && fit.score !== null) {
      score += Math.round(fit.score / 5);
      reasons.push(`Fit score ${fit.score}/100 (${fit.basedOn} of 6 factors)`);
    }
    if (venue.tier) { score += TIER_POINTS[venue.tier]; reasons.push(TIER_TEXT[venue.tier]); }
    if (since === null) { score += 10; reasons.push("Never contacted"); }
    else if (since >= 90) { score += 8; reasons.push(`Last contacted ${since} days ago`); }
    else { score += 4; reasons.push(`Last contacted ${since} days ago`); }
    // Skip the ±5 when a published fit score already used this signal as its outcomes factor.
    const outcomesUsedLearned = fit && fit.score !== null && fit.factors.some((factor) =>
      factor.factor === "outcomes" && factor.known && venue.learned != null && factor.reason === venue.learned.reason);
    if (venue.learned && !outcomesUsedLearned) { score += venue.learned.points; reasons.push(venue.learned.reason); }
    score += SEASON_POINTS[venue.season];
    if (venue.season === "open_now") reasons.push("Booking season is open");
    else if (venue.season === "opens_soon") reasons.push("Booking season opens soon");
    else if (venue.season === "closed") reasons.push("Booking season is closed");

    const ruleWarnings: string[] = [];
    if (rules.maxDriveMinutes !== null) {
      if (venue.driveMinutes === null) ruleWarnings.push("Drive time not recorded; check it against your limit.");
      else if (venue.driveMinutes > rules.maxDriveMinutes) {
        ruleWarnings.push(`${venue.driveMinutes} minutes away; your limit is ${rules.maxDriveMinutes}.`);
        score -= 25;
      }
    }
    const region = regionMatch(rules.regions, venue);
    if (region.status === "unknown") ruleWarnings.push("Region not recorded; check it against your regions.");
    else if (region.status === "no_match") {
      ruleWarnings.push(`${venue.region!.trim()} is outside your regions.`);
      score -= 15;
    }

    ranked.push({
      venueId: venue.venueId, name: venue.name, city: venue.city, score,
      contactPath: venue.hasEmail ? "email" : venue.hasWebsite ? "web_form" : "call",
      tier: venue.tier, lastContactedOn: venue.lastContactedOn, reasons, ruleWarnings, fit
    });
  }

  ranked.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.venueId.localeCompare(b.venueId));
  return {
    pitch: ranked.filter((item) => item.contactPath === "email").slice(0, VENUE_TARGET_LIMIT),
    callLane: ranked.filter((item) => item.contactPath !== "email").slice(0, VENUE_TARGET_LIMIT),
    excluded: excluded.sort((a, b) => a.name.localeCompare(b.name) || a.venueId.localeCompare(b.venueId))
  };
}

/** Task title for the call / web-form lane. A person makes the call or fills the form. */
export function venueContactLaneTaskTitle(name: string, path: Exclude<VenueContactPath, "email">) {
  return path === "web_form"
    ? `Use the web form: ${name} (ask about open dates and how they book)`
    : `Call: ${name} (ask about open dates and how they book)`;
}
