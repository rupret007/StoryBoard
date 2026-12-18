import { bookingStageLabel } from "./booking-stage-labels";

type Market = { city: string; region?: string | null; country?: string | null };
type HomeMarket = { homeCity: string | null; homeRegion: string | null; homeCountry: string | null };
type CapacityTarget = { targetCapacityMin: number | null; targetCapacityMax: number | null };
type FitVenue = Market & { capacity?: number | null; driveMinutesFromBase?: number | null };

export type VenueFitSignals = {
  venueId: string;
  hasBookingEmail: boolean;
  hasWebsite: boolean;
  playedBefore?: boolean;
  activeStage?: string | null;
  lastPitchedAt?: Date | null;
  hasReply?: boolean;
};

export type VenueFit = {
  level: "strong" | "possible" | "weak" | "unknown";
  reasons: Array<{
    kind: "capacity" | "market" | "drive" | "contact" | "history";
    ok: boolean | null;
    text: string;
  }>;
};

export const bookingMarketMatches = (venue: Market, profile: HomeMarket) => {
  const normalize = (value: string) => value.trim().toLowerCase();
  const { homeCountry, homeRegion, homeCity } = profile;
  if (homeCountry && venue.country && normalize(homeCountry) !== normalize(venue.country)) return false;
  if (homeRegion && venue.region) return normalize(homeRegion) === normalize(venue.region);
  return !homeCity || normalize(homeCity) === normalize(venue.city);
};

export function bookingCapacityMismatch(capacity: number | null | undefined, target: CapacityTarget) {
  if (capacity == null) return null;
  if (capacity < (target.targetCapacityMin ?? 0)) return "below";
  if (capacity > (target.targetCapacityMax ?? Infinity)) return "above";
  return null;
}

const pitchDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function venueFit(venue: FitVenue, profile: (HomeMarket & CapacityTarget) | null, signals: VenueFitSignals): VenueFit {
  const { capacity, driveMinutesFromBase: minutes } = venue;
  const min = profile?.targetCapacityMin;
  const max = profile?.targetCapacityMax;
  const target = min != null && max != null ? `${min}–${max}` : min != null ? `${min}+` : `up to ${max}`;
  const mismatch = profile && bookingCapacityMismatch(capacity, profile);
  const capacityOk = capacity == null || (min == null && max == null) ? null : !mismatch;
  const reasons: VenueFit["reasons"] = [{
    kind: "capacity", ok: capacityOk,
    text: capacityOk == null ? "Capacity unknown" :
      `Capacity ${capacity} ${mismatch ? `is ${mismatch}` : "fits"} your ${target} target`
  }];
  const market = profile?.homeRegion && venue.region ? profile.homeRegion.trim() : profile?.homeCity?.trim();
  const marketOk = profile && !bookingMarketMatches(venue, profile) ? false : market ? true : null;
  reasons.push({
    kind: "market", ok: marketOk,
    text: marketOk === false ? "Outside your home region" : marketOk === true
      ? `In your home ${profile?.homeRegion && venue.region ? "region" : "city"} (${market})`
      : "Home market unknown"
  });
  const driveOk = minutes == null || (minutes > 180 && minutes <= 360) ? null : minutes <= 180;
  if (minutes != null) {
    const duration = minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
    reasons.push({
      kind: "drive", ok: driveOk,
      text: driveOk === true ? `About ${duration} from home` : driveOk === false ? "Over 6 h drive" :
        `About ${duration} drive — pair with nearby dates`
    });
  }
  const { hasBookingEmail, hasWebsite, playedBefore, activeStage, lastPitchedAt } = signals;
  reasons.push({
    kind: "contact", ok: hasBookingEmail ? true : hasWebsite ? null : false,
    text: hasBookingEmail ? "Booking email on file" : hasWebsite
      ? "No booking email yet — check the venue website" : "No way to reach the booker yet"
  });
  if (playedBefore) reasons.push({ kind: "history", ok: true, text: "You've played here" });
  if (activeStage) reasons.push({ kind: "history", ok: null, text: `In progress: ${bookingStageLabel(activeStage)}` });
  if (lastPitchedAt) reasons.push({ kind: "history", ok: null, text: `Pitched ${pitchDate.format(lastPitchedAt)}` });

  // A strong fit needs capacity, a local market or short drive, and email.
  // A capacity mismatch or both market and drive mismatches make a fit weak.
  let level: VenueFit["level"] = "possible";
  if (!profile) level = "unknown";
  else if (capacityOk && (marketOk || driveOk) && hasBookingEmail) level = "strong";
  else if (capacityOk === false || (marketOk === false && driveOk === false)) level = "weak";
  return { level, reasons };
}

export function venueNextStep(fit: VenueFit, signals: VenueFitSignals) {
  const id = encodeURIComponent(signals.venueId);
  if (!signals.hasBookingEmail) return { label: "Add a booking contact", href: `/contacts?venue=${id}#add-contact` };
  if (signals.activeStage) return { label: "Open in pipeline", href: "/booking" };
  if (signals.lastPitchedAt && !signals.hasReply) return { label: "Follow up", href: "/booking-loop" };
  if (fit.level !== "weak") return { label: "Add to a pitch batch", href: "/booking-campaigns?from=venues" };
  return { label: "Review fit", href: `/venues#fit-${id}` };
}

export type VenueResearch = VenueFit & {
  id: string;
  name: string;
  city: string;
  region: string | null;
  capacity: number | null;
  fitScore: number | null;
  nextStep: ReturnType<typeof venueNextStep>;
};
