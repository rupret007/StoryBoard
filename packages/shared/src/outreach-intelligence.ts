import { safeExternalUrl } from "./provenance";
import { bandDay, bandTimeZone } from "./band-time";
import type { ArtistBookingProfileInput } from "./schemas/booking-acquisition";
import { dateTimeLocalToIso } from "./zoned-date-time";

export type OutreachProfile = ArtistBookingProfileInput & { bandName: string };
export type OutreachTarget = {
  id: string;
  kind: "venue" | "band" | "promoter";
  name: string;
  city?: string | null;
  genres?: string[];
  capacity?: number | null;
  sample?: boolean;
  venueStaff?: boolean;
  eventKind?: "festival" | "private_event" | "corporate_event";
  /** Display-only facts from this workspace, never inputs to ranking or pitch copy. */
  networkHistory?: string[];
  savedLink?: string | null;
  possibleSource?: { url: string; checked: string; style: string } | null;
  notes?: string | null;
  oversizedHeadlinerRoom?: boolean;
  hasEmail?: boolean;
  hasContact?: boolean;
  showSwap?: boolean;
  blockedReason?: string | null;
  status?: string;
  replyIntent?: string | null;
  replySummary?: string | null;
  providerThreadId?: string | null;
  followUpDueAt?: string | null;
  window?: string;
};

/** A profile is an intentional outbound click. Never forward credentials, tokens or local destinations. */
export function outreachProfileLink(value: string | null | undefined): string | null {
  if (!value || !/^https:\/\//i.test(value) || /[?#\\]/.test(value) || /\p{Cc}/u.test(value)) return null;
  const href = safeExternalUrl(value);
  if (!href) return null;
  const { hostname, port } = new URL(href);
  if (port || !/\.[a-z]{2,}$/i.test(hostname) || /\.(?:local|localhost|lan|internal|home|arpa|onion)$/i.test(hostname)) return null;
  return href;
}

export const outreachStages = {
  queued: "Ready for review",
  sent: "Sent",
  replied_warm: "Reply received",
  follow_up_due: "Follow-up due",
  booked: "Booked",
  passed: "Passed",
  excluded: "Excluded"
} as const;
export type OutreachStage = keyof typeof outreachStages;

export function normalizeOutreachPipelineStage(
  input:
    | (Pick<OutreachTarget, "status" | "replyIntent" | "followUpDueAt"> & {
        excluded?: boolean;
        now?: Date;
      })
    | string
): OutreachStage {
  const row = typeof input === "string" ? { status: input } : input;
  const status = row.status?.toLowerCase() ?? "";
  if (row.excluded || ["excluded", "disqualified", "asked_to_stop"].includes(status)) return "excluded";
  if (status === "booked") return "booked";
  if (["passed", "declined", "decline"].includes(status) || row.replyIntent === "decline") return "passed";
  if (
    status === "follow_up_due" ||
    (row.now && row.followUpDueAt && Date.parse(row.followUpDueAt) <= +row.now)
  )
    return "follow_up_due";
  if (
    ["reply_logged", "replied", "interested", "replied_warm", "warm"].includes(status) ||
    (row.replyIntent && row.replyIntent !== "out_of_office")
  )
    return "replied_warm";
  return status === "sent" || row.replyIntent === "out_of_office" ? "sent" : "queued";
}

export function scoreOutreachTarget(target: OutreachTarget, profile: ArtistBookingProfileInput) {
  const { capacity, kind } = target;
  const { targetCapacityMax: max, targetCapacityMin: min } = profile;
  const oversized = capacity != null && max != null && capacity > max * 2.5;
  const marked = target.oversizedHeadlinerRoom || /oversized[ _-]+headliner/i.test(target.notes ?? "");
  const reason =
    target.blockedReason ||
    (marked
      ? "This venue was marked as too large for a headline show."
      : oversized
        ? `This venue holds ${capacity} people, more than 2.5 times your limit of ${max}.`
        : null);
  const genres = new Set(profile.genres?.map((g) => g.trim().toLowerCase()));
  const genreFit =
    !genres.size || !target.genres?.length
      ? 10
      : target.genres.some((g) => genres.has(g.trim().toLowerCase()))
        ? 30
        : 0;
  const roomFit = capacity == null || max == null ? 15 : capacity > max || capacity < (min ?? 0) ? 5 : 30;
  const contactQuality = target.hasEmail ? 20 : target.hasContact ? 10 : 0;
  const swapPotential =
    target.showSwap || (kind === "band" && profile.showSwapMarket?.trim()) ? 20 : kind === "band" ? 10 : 0;
  return {
    score: genreFit + roomFit + contactQuality + swapPotential,
    breakdown: { genreFit, roomFit, contactQuality, swapPotential },
    excluded: Boolean(reason),
    reason
  };
}

export function planOutreachWaves(
  targets: OutreachTarget[],
  profile: ArtistBookingProfileInput,
  options: { now: Date; timeZone?: string; wave1Limit?: number }
) {
  const timeZone = bandTimeZone(options.timeZone);
  const day = new Date(bandDay(options.now, timeZone));
  // Advance by calendar days so DST never changes the proposed local hour.
  do {
    day.setUTCDate(day.getUTCDate() + 1);
  } while (
    day.getUTCDay() !== 2 ||
    (day.getUTCMonth() === 11 && day.getUTCDate() >= 20) ||
    (day.getUTCMonth() === 0 && day.getUTCDate() <= 4)
  );
  const window = dateTimeLocalToIso(day.toISOString().slice(0, 10) + "T09:30", timeZone);
  if (!window.ok) throw new Error(window.message);
  const ranked = targets
    .map((target) => {
      const fit = scoreOutreachTarget(target, profile);
      const stage = normalizeOutreachPipelineStage({ ...target, excluded: fit.excluded, now: options.now });
      return { ...target, ...fit, stage };
    })
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const eligible = ranked.filter((row) => row.stage !== "excluded");
  const limit = Math.max(0, options.wave1Limit ?? 10);
  const first = eligible
    .filter(row => row.score >= 60 && ["queued", "follow_up_due", "replied_warm"].includes(row.stage))
    .slice(0, limit);
  return {
    wave1: first,
    wave2: eligible.filter((row) => !first.includes(row)),
    excluded: ranked.filter((row) => row.stage === "excluded"),
    wave2At: window.value,
    timeZone
  };
}

export type OutreachWorkspace = {
  profile: OutreachProfile;
  plan: ReturnType<typeof planOutreachWaves>;
  counts: Record<OutreachStage, number>;
};
