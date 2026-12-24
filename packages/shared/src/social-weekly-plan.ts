/**
 * Monday social plan, local week approval, and pasted analytics snapshots.
 * This module does not call a platform, schedule a post, or send one.
 */
import { z } from "zod";
import { bandAddDays, bandDay, bandDayLabel, bandInstantDay, bandShortDayLabel, bandShowTimeLabel, bandTimeZone } from "./band-time";
import { showPromotionDeadline, showPromotionHref, type ShowPromotionStepKey } from "./show-promotion";
import {
  GOATCOUNTER_SITE_CODES,
  PRELAUNCH_BASELINE_KINDS,
  PRELAUNCH_CHECK_STATES,
  UTM_TOKEN,
  type GoatCounterSiteCode,
  type PrelaunchBaselineKind
} from "./prelaunch-analytics";
import { containsBannedPhrase, resolveBandSocialVoice, SOCIAL_VOICE_KEYS, stripBannedPhrases, type SocialVoiceKey } from "./social";

export const SOCIAL_WEEKLY_PLAN_VERSION = "social_weekly_plan_v1" as const;
export const SOCIAL_ANALYTICS_SNAPSHOT_VERSION = "social_analytics_snapshot_v1" as const;
export const SOCIAL_WEEKLY_PLAN_APPROVAL_VERSION = "social_weekly_plan_approval_v1" as const;
/** Local authorization for one weekly-plan item. Not an executable send. */
export const SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION = "social_weekly_plan_item" as const;
export const SOCIAL_ANALYTICS_SOURCES = ["goatcounter", "facebook", "instagram", "youtube", "tiktok", "metricool"] as const;
/** Paste form and composer defaults. TikTok stays readable on old rows. Metricool arrives from the bridge. */
export const SOCIAL_ANALYTICS_PASTE_SOURCES = ["goatcounter", "facebook", "instagram", "youtube"] as const;
export type SocialAnalyticsSource = (typeof SOCIAL_ANALYTICS_SOURCES)[number];
export const SOCIAL_ANALYTICS_CADENCES = ["baseline", "weekly"] as const;
export type SocialAnalyticsCadence = (typeof SOCIAL_ANALYTICS_CADENCES)[number];
export const SOCIAL_WEEKLY_PLAN_ITEM_CAP = 40;
export const SOCIAL_WEEKLY_PLAN_LIST_CAP = 12;
export const SOCIAL_ANALYTICS_SNAPSHOT_LIST_CAP = 24;
export const SOCIAL_WEEKLY_FILLER_CAP = 3;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SECRET_TEXT = /bearer\s|access_token|refresh_token|client_secret|storagekey|private_key|api_key|[a-f0-9]{32,}/i;
const SECRET_KEY = /token|secret|password|authorization|bearer|credential|cookie|storage|refresh|api[-_]?key|private|session/i;

const ARC: { key: ShowPromotionStepKey; title: string }[] = [
  { key: "announce", title: "Announce the show" },
  { key: "remind", title: "Share a week-of reminder" },
  { key: "day-of", title: "Share a day-of reminder" },
  { key: "thank", title: "Thank fans and the venue" }
];

const METRIC_KEYS = [
  "impressions",
  "reach",
  "views",
  "likes",
  "comments",
  "shares",
  "saves",
  "followers",
  "followerChange",
  "engagements",
  "clicks",
  "plays",
  "watchTimeSeconds",
  "subscribers",
  "landingArrivals",
  "qualifyingPlays",
  "spend",
  "cadence",
  "periodStart",
  "periodEnd",
  "note",
  "siteCode",
  "baselineKind",
  "utmSource",
  "utmMedium",
  "utmCampaign",
  "utmContent",
  "goatcounterHit",
  "utmCapture",
  "bioClickthrough"
] as const;

type MetricKey = (typeof METRIC_KEYS)[number];

export type SocialAnalyticsMetrics = Partial<Record<MetricKey, number | string>>;

export type SocialWeeklyPlanItem = {
  id: string;
  kind: "promo_arc" | "filler";
  step: ShowPromotionStepKey | null;
  title: string;
  detail: string;
  idea: string;
  eventId: string | null;
  assetId: string | null;
  dueOn: string | null;
  href: string;
  publishes: false;
};

export type SocialWeeklyPlanShow = {
  id: string;
  artistId: string;
  type: string;
  status: string;
  title: string;
  startsAt: Date | string | null;
  timezone: string | null;
  locationName: string | null;
  venueName?: string | null;
};

export type SocialWeeklyPlanAsset = {
  id: string;
  artistId: string;
  filename: string;
  kind: string;
  uploadStatus: string;
  publicUrl?: string | null;
};

export type SocialWeeklyPlanDraft = {
  version: typeof SOCIAL_WEEKLY_PLAN_VERSION;
  weekStart: string;
  weekEnd: string;
  timeZone: string;
  voiceKey: SocialVoiceKey;
  voiceLabel: string;
  voiceNote: string;
  items: SocialWeeklyPlanItem[];
  source: {
    confirmedShowCount: number;
    assetCount: number;
    undatedConfirmedShows: number;
    truncated: boolean;
  };
  externalWrites: false;
  publishes: false;
};

export type SocialWeeklyPlanView = {
  id: string;
  artistId: string;
  weekStart: string;
  weekEnd: string;
  status: "drafted" | "pending_approval" | "approved";
  statusLabel: string;
  voiceKey: SocialVoiceKey;
  voiceLabel: string;
  voiceNote: string;
  timeZone: string;
  items: SocialWeeklyPlanItem[];
  undatedConfirmedShows: number;
  unreadable: boolean;
  publishes: false;
  externalWrites: false;
};

export type SocialWeeklyPlanList = {
  version: typeof SOCIAL_WEEKLY_PLAN_VERSION;
  artistId: string;
  voiceKey: SocialVoiceKey;
  voiceLabel: string;
  voiceNote: string;
  timeZone: string;
  currentWeekStart: string;
  currentWeekEnd: string;
  plans: SocialWeeklyPlanView[];
  externalWrites: false;
  publishes: false;
  notice: string;
  emptyDetail: string | null;
};

export type SocialAnalyticsSnapshotView = {
  id: string;
  artistId: string;
  platform: SocialAnalyticsSource;
  platformLabel: string;
  cadence: SocialAnalyticsCadence | null;
  cadenceLabel: string | null;
  siteCode: GoatCounterSiteCode | null;
  baselineKind: PrelaunchBaselineKind | null;
  baselineKindLabel: string | null;
  capturedAt: string;
  capturedLabel: string;
  metrics: SocialAnalyticsMetrics;
  redacted: boolean;
  externalReads: false;
};

export type SocialWeeklyPlanApprovalResult = {
  version: typeof SOCIAL_WEEKLY_PLAN_VERSION;
  artistId: string;
  planId: string;
  status: "approved";
  createdCount: number;
  approvalCount: number;
  approvals: { id: string; itemId: string }[];
  publishes: false;
  externalWrites: false;
  notice: string;
  list: SocialWeeklyPlanList;
};

export type ParsedSocialAnalyticsSnapshot = {
  platform: SocialAnalyticsSource;
  capturedAt: Date;
  metrics: SocialAnalyticsMetrics;
};

export type SocialAnalyticsSnapshotList = {
  version: typeof SOCIAL_ANALYTICS_SNAPSHOT_VERSION;
  artistId: string;
  externalReads: false;
  snapshots: SocialAnalyticsSnapshotView[];
  notice: string;
  emptyDetail: string | null;
};

export class SocialWeeklyPlanInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SocialWeeklyPlanInputError";
  }
}

export const socialWeeklyPlanDraftRequestSchema = z.object({
  weekStart: z.string().regex(DAY).optional()
}).strict();

const PLAN_NOTICE = "A draft stays in BandDuder. Approving a week records that decision locally. Nothing is posted, scheduled, or sent.";
const SNAPSHOT_NOTICE = "These counts were recorded for this band. BandDuder did not call GoatCounter, Facebook, Instagram, YouTube, or TikTok.";
const APPROVAL_NOTICE = "This week is approved in BandDuder. Nothing was posted or sent.";

export function socialVoiceLabel(voice: SocialVoiceKey): string {
  if (voice === "stalemate") return "Stalemate";
  if (voice === "rad_dad") return "Rad Dad";
  return "Neutral";
}

export function socialVoiceBadgeVariant(voice: SocialVoiceKey): "violet" | "warning" | "neutral" {
  if (voice === "stalemate") return "violet";
  if (voice === "rad_dad") return "warning";
  return "neutral";
}

export function socialVoiceNote(voice: SocialVoiceKey): string {
  if (voice === "stalemate") return "Dry and direct. No hype.";
  if (voice === "rad_dad") return "Crowd-first and energetic.";
  return "No saved voice. Ideas stay plain.";
}

export function socialWeekContaining(day: string): { weekStart: string; weekEnd: string } {
  if (!DAY.test(day)) throw new SocialWeeklyPlanInputError("Week start must be a Monday.");
  const date = new Date(`${day}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new SocialWeeklyPlanInputError("Week start must be a Monday.");
  const weekday = date.getUTCDay();
  const delta = weekday === 0 ? -6 : 1 - weekday;
  const weekStart = bandAddDays(day, delta);
  return { weekStart, weekEnd: bandAddDays(weekStart, 6) };
}

export function socialWeekForInstant(now: Date, timeZone: string | null | undefined) {
  const zone = bandTimeZone(timeZone);
  const day = bandDay(now, zone);
  return { ...socialWeekContaining(day), timeZone: zone, bandDay: day };
}

/** Current Monday through eight Mondays ahead, in the band's zone. */
export function assertSocialDraftWeek(weekStart: string, now: Date, timeZone: string | null | undefined) {
  const current = socialWeekForInstant(now, timeZone);
  const week = socialWeekContaining(weekStart);
  if (week.weekStart !== weekStart) throw new SocialWeeklyPlanInputError("Week start must be a Monday.");
  const latest = bandAddDays(current.weekStart, 56);
  if (weekStart < current.weekStart || weekStart > latest) {
    throw new SocialWeeklyPlanInputError("That week is outside the draft window. Nothing was posted.");
  }
  return { ...week, timeZone: current.timeZone };
}

export function socialWeekInstant(weekStart: string): Date {
  const week = socialWeekContaining(weekStart);
  if (week.weekStart !== weekStart) throw new SocialWeeklyPlanInputError("Week start must be a Monday.");
  return new Date(`${weekStart}T12:00:00.000Z`);
}

function plain(value: string, max: number): string {
  let cleaned = "";
  for (const char of value) cleaned += char.charCodeAt(0) < 32 ? " " : char;
  return cleaned.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim().slice(0, max);
}

function safeIdea(voice: SocialVoiceKey, text: string): string {
  const stripped = plain(stripBannedPhrases(text, voice), 240);
  if (!stripped || containsBannedPhrase(stripped, voice) || SECRET_TEXT.test(stripped)) {
    return "Draft idea only. Nothing is posted.";
  }
  return stripped;
}

function promoIdea(voice: SocialVoiceKey, step: ShowPromotionStepKey, place: string, when: string): string {
  if (voice === "stalemate") {
    const lines: Record<ShowPromotionStepKey, string> = {
      announce: `Playing ${place}. ${when}.`,
      remind: `${place} is this week. ${when}.`,
      "day-of": `${place} today.`,
      thank: `Thanks to ${place}.`
    };
    return lines[step];
  }
  if (voice === "rad_dad") {
    const lines: Record<ShowPromotionStepKey, string> = {
      announce: `${place} on ${when}. Come sing along.`,
      remind: `This week at ${place}. Bring the people who know every chorus.`,
      "day-of": `Tonight at ${place}. The singalong is the point.`,
      thank: `Thanks to ${place}.`
    };
    return lines[step];
  }
  const labels: Record<ShowPromotionStepKey, string> = {
    announce: "Announce",
    remind: "Remind",
    "day-of": "Day of",
    thank: "Thank"
  };
  return `${labels[step]} the show at ${place} on ${when}.`;
}

function fillerIdea(voice: SocialVoiceKey, kind: string, filename: string): string {
  if (voice === "stalemate") return `Saved ${kind} "${filename}". An idea for later, not a post.`;
  if (voice === "rad_dad") return `Saved ${kind} "${filename}" could open a singalong. Still just an idea.`;
  return `Saved ${kind} "${filename}" can be used in a later draft.`;
}

function showDay(show: SocialWeeklyPlanShow, timeZone: string): string | null {
  return bandInstantDay(show.startsAt, timeZone, show.timezone);
}

export function buildSocialWeeklyPlan(input: {
  artistId: string;
  now: Date;
  voiceKey: SocialVoiceKey;
  timeZone: string | null | undefined;
  weekStart?: string;
  shows: readonly SocialWeeklyPlanShow[];
  assets: readonly SocialWeeklyPlanAsset[];
  undatedConfirmedShows?: number;
}): SocialWeeklyPlanDraft {
  const current = socialWeekForInstant(input.now, input.timeZone);
  const week = assertSocialDraftWeek(input.weekStart ?? current.weekStart, input.now, current.timeZone);
  const voiceKey = SOCIAL_VOICE_KEYS.includes(input.voiceKey) ? input.voiceKey : "unknown";
  const items: SocialWeeklyPlanItem[] = [];
  const showIds = new Set<string>();

  for (const show of input.shows) {
    if (show.artistId !== input.artistId || show.type !== "gig" || !["confirmed", "completed"].includes(show.status)) continue;
    if (!SAFE_ID.test(show.id)) continue;
    const day = showDay(show, week.timeZone);
    const title = plain(show.title, 80);
    if (!day || !title) continue;
    const place = plain(show.locationName ?? "", 80) || plain(show.venueName ?? "", 80);
    if (!place) continue;
    const when = bandDayLabel(day);
    for (const step of ARC) {
      if (step.key === "thank" ? show.status !== "completed" : show.status !== "confirmed") continue;
      const dueOn = showPromotionDeadline(day, step.key);
      if (dueOn < week.weekStart || dueOn > week.weekEnd) continue;
      showIds.add(show.id);
      items.push({
        id: `${show.id}:${step.key}`,
        kind: "promo_arc",
        step: step.key,
        title: `${step.title} - ${title}`,
        detail: `${bandDayLabel(dueOn)} at ${place}. ${show.status === "completed" ? "Completed show" : "Confirmed show"}. Draft only.`,
        idea: safeIdea(voiceKey, promoIdea(voiceKey, step.key, place, when)),
        eventId: show.id,
        assetId: null,
        dueOn,
        href: showPromotionHref(show.id, step.key),
        publishes: false
      });
    }
  }

  let assetCount = 0;
  for (const asset of input.assets) {
    if (assetCount >= SOCIAL_WEEKLY_FILLER_CAP) break;
    if (asset.artistId !== input.artistId || asset.uploadStatus !== "ready") continue;
    if (asset.kind !== "photo" && asset.kind !== "video") continue;
    if (!SAFE_ID.test(asset.id)) continue;
    const filename = plain(asset.filename, 60) || "saved media";
    assetCount += 1;
    items.push({
      id: `asset:${asset.id}`,
      kind: "filler",
      step: null,
      title: asset.kind === "video" ? "Saved video" : "Saved photo",
      detail: "From saved media. Draft only.",
      idea: safeIdea(voiceKey, fillerIdea(voiceKey, asset.kind, filename)),
      eventId: null,
      assetId: asset.id,
      dueOn: null,
      href: "/social",
      publishes: false
    });
  }

  items.sort((a, b) => (a.dueOn ?? "9999-99-99").localeCompare(b.dueOn ?? "9999-99-99") || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const truncated = items.length > SOCIAL_WEEKLY_PLAN_ITEM_CAP;
  return {
    version: SOCIAL_WEEKLY_PLAN_VERSION,
    weekStart: week.weekStart,
    weekEnd: week.weekEnd,
    timeZone: week.timeZone,
    voiceKey,
    voiceLabel: socialVoiceLabel(voiceKey),
    voiceNote: socialVoiceNote(voiceKey),
    items: items.slice(0, SOCIAL_WEEKLY_PLAN_ITEM_CAP),
    source: {
      confirmedShowCount: showIds.size,
      assetCount,
      undatedConfirmedShows: Math.max(0, Math.trunc(input.undatedConfirmedShows ?? 0)),
      truncated
    },
    externalWrites: false,
    publishes: false
  };
}

const storedItemSchema = z.object({
  id: z.string(),
  kind: z.enum(["promo_arc", "filler"]),
  step: z.enum(["announce", "remind", "day-of", "thank"]).nullable(),
  title: z.string(),
  detail: z.string(),
  idea: z.string(),
  eventId: z.string().nullable(),
  assetId: z.string().nullable(),
  dueOn: z.string().nullable(),
  href: z.string(),
  publishes: z.literal(false)
});

const storedPlanSchema = z.object({
  version: z.literal(SOCIAL_WEEKLY_PLAN_VERSION),
  timeZone: z.string().optional(),
  voiceKey: z.enum(SOCIAL_VOICE_KEYS).optional(),
  undatedConfirmedShows: z.number().optional(),
  items: z.array(z.unknown()).optional()
});

function cleanHref(value: string): string | null {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("://") || value.includes("..")) return null;
  if (value !== "/social" && !value.startsWith("/operations/events/")) return null;
  if (value.length > 300 || SECRET_TEXT.test(value)) return null;
  return value;
}

function cleanCopy(value: string, max: number): string | null {
  const text = plain(value, max);
  if (!text || SECRET_TEXT.test(text)) return null;
  return text;
}

function readItems(raw: unknown): SocialWeeklyPlanItem[] {
  if (!Array.isArray(raw)) return [];
  const items: SocialWeeklyPlanItem[] = [];
  for (const entry of raw) {
    const parsed = storedItemSchema.safeParse(entry);
    if (!parsed.success) continue;
    const title = cleanCopy(parsed.data.title, 200);
    const detail = cleanCopy(parsed.data.detail, 400);
    const idea = cleanCopy(parsed.data.idea, 400);
    const href = cleanHref(parsed.data.href);
    if (!title || !detail || !idea || !href) continue;
    const eventId = parsed.data.eventId && SAFE_ID.test(parsed.data.eventId) ? parsed.data.eventId : null;
    const assetId = parsed.data.assetId && SAFE_ID.test(parsed.data.assetId) ? parsed.data.assetId : null;
    const dueOn = parsed.data.dueOn && DAY.test(parsed.data.dueOn) ? parsed.data.dueOn : null;
    const promoId = eventId && parsed.data.step ? `${eventId}:${parsed.data.step}` : "";
    const fillerId = assetId ? `asset:${assetId}` : "";
    if (parsed.data.kind === "promo_arc" && parsed.data.id !== promoId) continue;
    if (parsed.data.kind === "filler" && parsed.data.id !== fillerId) continue;
    items.push({
      id: parsed.data.id,
      kind: parsed.data.kind,
      step: parsed.data.kind === "promo_arc" ? parsed.data.step : null,
      title,
      detail,
      idea,
      eventId: parsed.data.kind === "promo_arc" ? eventId : null,
      assetId: parsed.data.kind === "filler" ? assetId : null,
      dueOn,
      href,
      publishes: false
    });
  }
  return items.slice(0, SOCIAL_WEEKLY_PLAN_ITEM_CAP);
}

function planStatus(value: string): SocialWeeklyPlanView["status"] {
  if (value === "pending_approval" || value === "approved") return value;
  return "drafted";
}

function statusLabel(status: SocialWeeklyPlanView["status"]): string {
  if (status === "pending_approval") return "Waiting for approval";
  if (status === "approved") return "Approved";
  return "Draft";
}

export function presentStoredWeeklyPlan(row: {
  id: string;
  artistId: string;
  weekStart: Date;
  status: string;
  items: unknown;
}): SocialWeeklyPlanView {
  const weekStart = row.weekStart.toISOString().slice(0, 10);
  const parsed = storedPlanSchema.safeParse(row.items);
  const voiceKey = parsed.success && parsed.data.voiceKey ? parsed.data.voiceKey : "unknown";
  const items = parsed.success ? readItems(parsed.data.items) : [];
  const timeZone = bandTimeZone(parsed.success ? parsed.data.timeZone : null);
  const undated = parsed.success && typeof parsed.data.undatedConfirmedShows === "number" && Number.isInteger(parsed.data.undatedConfirmedShows) && parsed.data.undatedConfirmedShows >= 0 && parsed.data.undatedConfirmedShows <= 1000
    ? parsed.data.undatedConfirmedShows
    : 0;
  let weekEnd = bandAddDays(weekStart, 6);
  try {
    weekEnd = socialWeekContaining(weekStart).weekEnd;
  } catch {
    weekEnd = bandAddDays(weekStart, 6);
  }
  return {
    id: row.id,
    artistId: row.artistId,
    weekStart,
    weekEnd,
    status: planStatus(row.status),
    statusLabel: statusLabel(planStatus(row.status)),
    voiceKey,
    voiceLabel: socialVoiceLabel(voiceKey),
    voiceNote: socialVoiceNote(voiceKey),
    timeZone,
    items,
    undatedConfirmedShows: undated,
    unreadable: !parsed.success,
    publishes: false,
    externalWrites: false
  };
}

export function presentSocialWeeklyPlanList(input: {
  artistId: string;
  voiceKey: SocialVoiceKey;
  timeZone: string;
  now: Date;
  plans: SocialWeeklyPlanView[];
}): SocialWeeklyPlanList {
  const week = socialWeekForInstant(input.now, input.timeZone);
  const voiceKey = SOCIAL_VOICE_KEYS.includes(input.voiceKey) ? input.voiceKey : "unknown";
  const plans = input.plans.filter((plan) => plan.artistId === input.artistId).slice(0, SOCIAL_WEEKLY_PLAN_LIST_CAP);
  return {
    version: SOCIAL_WEEKLY_PLAN_VERSION,
    artistId: input.artistId,
    voiceKey,
    voiceLabel: socialVoiceLabel(voiceKey),
    voiceNote: socialVoiceNote(voiceKey),
    timeZone: week.timeZone,
    currentWeekStart: week.weekStart,
    currentWeekEnd: week.weekEnd,
    plans,
    externalWrites: false,
    publishes: false,
    notice: PLAN_NOTICE,
    emptyDetail: plans.length === 0 ? "No weekly plan is saved. A draft uses confirmed shows and saved media. Nothing is posted." : null
  };
}

function cleanCount(value: unknown, allowNegative = false): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) return undefined;
  if (Math.abs(value) > 1_000_000_000_000) return undefined;
  if (!allowNegative && value < 0) return undefined;
  return value;
}

export function presentSocialAnalyticsMetrics(raw: unknown): { metrics: SocialAnalyticsMetrics; redacted: boolean } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { metrics: {}, redacted: raw != null };
  const metrics: SocialAnalyticsMetrics = {};
  let redacted = false;
  const record = raw as Record<string, unknown>;
  const allowed = new Set<string>(METRIC_KEYS);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key) || SECRET_KEY.test(key)) redacted = true;
  }
  for (const key of METRIC_KEYS) {
    if (!Object.hasOwn(record, key)) continue;
    const value = record[key];
    if (key === "cadence") {
      if (value === "baseline" || value === "weekly") metrics.cadence = value;
      else redacted = true;
      continue;
    }
    if (key === "siteCode") {
      if (value === "stalemate" || value === "raddad") metrics.siteCode = value;
      else redacted = true;
      continue;
    }
    if (key === "baselineKind") {
      if (value === "historical_prelaunch" || value === "launch_refresh") metrics.baselineKind = value;
      else redacted = true;
      continue;
    }
    if (key === "utmSource" || key === "utmMedium" || key === "utmCampaign" || key === "utmContent") {
      if (typeof value === "string" && UTM_TOKEN.test(value)) metrics[key] = value;
      else redacted = true;
      continue;
    }
    if (key === "goatcounterHit" || key === "utmCapture" || key === "bioClickthrough") {
      if (value === "pass" || value === "fail" || value === "not_checked") metrics[key] = value;
      else redacted = true;
      continue;
    }
    if (key === "periodStart" || key === "periodEnd") {
      if (typeof value === "string" && DAY.test(value)) metrics[key] = value;
      else redacted = true;
      continue;
    }
    if (key === "note") {
      const note = typeof value === "string" ? cleanCopy(value, 160) : null;
      if (note) metrics.note = note;
      else redacted = true;
      continue;
    }
    const count = cleanCount(value, key === "followerChange");
    if (count === undefined) redacted = true;
    else metrics[key] = count;
  }
  return { metrics, redacted };
}

const PLATFORM_LABEL: Record<SocialAnalyticsSource, string> = {
  goatcounter: "GoatCounter",
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
  metricool: "Metricool"
};

function cadenceLabel(cadence: SocialAnalyticsCadence | null): string | null {
  if (cadence === "baseline") return "Baseline";
  if (cadence === "weekly") return "Weekly";
  return null;
}

function baselineKindLabel(kind: PrelaunchBaselineKind | null): string | null {
  if (kind === "historical_prelaunch") return "Historical pre-launch";
  if (kind === "launch_refresh") return "Launch refresh";
  return null;
}

export function presentStoredAnalyticsSnapshot(row: {
  id: string;
  artistId: string;
  platform: string;
  capturedAt: Date;
  metrics: unknown;
}, timeZone: string): SocialAnalyticsSnapshotView | null {
  if (!SOCIAL_ANALYTICS_SOURCES.includes(row.platform as SocialAnalyticsSource)) return null;
  const platform = row.platform as SocialAnalyticsSource;
  const presented = presentSocialAnalyticsMetrics(row.metrics);
  const cadence = presented.metrics.cadence === "baseline" || presented.metrics.cadence === "weekly" ? presented.metrics.cadence : null;
  const siteCode = presented.metrics.siteCode === "stalemate" || presented.metrics.siteCode === "raddad" ? presented.metrics.siteCode : null;
  const baselineKind = presented.metrics.baselineKind === "historical_prelaunch" || presented.metrics.baselineKind === "launch_refresh"
    ? presented.metrics.baselineKind
    : null;
  const capturedLabel = bandShowTimeLabel(row.capturedAt, timeZone, timeZone) ?? bandShortDayLabel(row.capturedAt.toISOString().slice(0, 10));
  return {
    id: row.id,
    artistId: row.artistId,
    platform,
    platformLabel: PLATFORM_LABEL[platform],
    cadence,
    cadenceLabel: cadenceLabel(cadence),
    siteCode,
    baselineKind,
    baselineKindLabel: baselineKindLabel(baselineKind),
    capturedAt: row.capturedAt.toISOString(),
    capturedLabel,
    metrics: presented.metrics,
    redacted: presented.redacted,
    externalReads: false
  };
}

export function presentSocialAnalyticsSnapshotList(input: {
  artistId: string;
  snapshots: SocialAnalyticsSnapshotView[];
}): SocialAnalyticsSnapshotList {
  const snapshots = input.snapshots.filter((row) => row.artistId === input.artistId).slice(0, SOCIAL_ANALYTICS_SNAPSHOT_LIST_CAP);
  return {
    version: SOCIAL_ANALYTICS_SNAPSHOT_VERSION,
    artistId: input.artistId,
    externalReads: false,
    snapshots,
    notice: SNAPSHOT_NOTICE,
    emptyDetail: snapshots.length === 0 ? "No analytics snapshot is recorded for this band." : null
  };
}

export function resolveWeeklyPlanVoice(profileVoice: string | null | undefined, bandName: string): SocialVoiceKey {
  return resolveBandSocialVoice({
    bandName,
    saved: profileVoice ? { voiceKey: profileVoice } : null
  }).voiceKey;
}

export function socialWeeklyPlanItemSourceKey(planId: string, itemId: string): string {
  return `social_weekly_plan:${planId}:${itemId}`;
}

export function socialWeeklyPlanApprovalPayload(plan: { id: string; weekStart: string }, item: SocialWeeklyPlanItem, eventOwned: boolean) {
  const eventId = eventOwned && item.eventId ? item.eventId : null;
  return {
    sourceKey: socialWeeklyPlanItemSourceKey(plan.id, item.id),
    title: item.title,
    actionType: SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION,
    eventId,
    payload: {
      version: SOCIAL_WEEKLY_PLAN_APPROVAL_VERSION,
      planId: plan.id,
      weekStart: plan.weekStart,
      itemId: item.id,
      kind: item.kind,
      step: item.step,
      dueOn: item.dueOn,
      eventId,
      assetId: item.assetId,
      publishes: false as const,
      externalWrites: false as const
    }
  };
}

const COUNT = z.number().int().nonnegative().max(1_000_000_000_000);

const UTM_VALUE = z.string().regex(UTM_TOKEN);
const CHECK_STATE = z.enum(PRELAUNCH_CHECK_STATES);

export const socialAnalyticsSnapshotIngestSchema = z.object({
  platform: z.enum(SOCIAL_ANALYTICS_SOURCES),
  cadence: z.enum(SOCIAL_ANALYTICS_CADENCES),
  capturedAt: z.string().datetime({ offset: true }).optional(),
  periodStart: z.string().regex(DAY).optional(),
  periodEnd: z.string().regex(DAY).optional(),
  reach: COUNT.optional(),
  views: COUNT.optional(),
  followers: COUNT.optional(),
  subscribers: COUNT.optional(),
  landingArrivals: COUNT.optional(),
  qualifyingPlays: COUNT.optional(),
  spend: COUNT.optional(),
  note: z.string().max(160).optional(),
  siteCode: z.enum(GOATCOUNTER_SITE_CODES).optional(),
  baselineKind: z.enum(PRELAUNCH_BASELINE_KINDS).optional(),
  utmSource: UTM_VALUE.optional(),
  utmMedium: UTM_VALUE.optional(),
  utmCampaign: UTM_VALUE.optional(),
  utmContent: UTM_VALUE.optional(),
  goatcounterHit: CHECK_STATE.optional(),
  utmCapture: CHECK_STATE.optional(),
  bioClickthrough: CHECK_STATE.optional()
}).strict();

const ANALYTIC_COUNTS = ["reach", "views", "followers", "subscribers", "landingArrivals", "qualifyingPlays", "spend"] as const;

function rejectSecretAnalyticsShape(value: unknown, key = ""): void {
  if (key && SECRET_KEY.test(key)) {
    throw new SocialWeeklyPlanInputError("That snapshot includes a field BandDuder will not store. Nothing was saved.");
  }
  if (typeof value === "string" && (SECRET_TEXT.test(value) || /https?:\/\//i.test(value) || /(?:^|\/)data\/social-media\b|(?:^|[\\/])(?:Users|home|var|tmp)\b|^[A-Za-z]:\\|^file:/i.test(value))) {
    throw new SocialWeeklyPlanInputError("That snapshot includes a secret, a link, or a local path. Nothing was saved.");
  }
  if (Array.isArray(value)) {
    throw new SocialWeeklyPlanInputError("That snapshot was not valid. Nothing was saved.");
  }
  if (value && typeof value === "object") {
    for (const [child, inner] of Object.entries(value)) rejectSecretAnalyticsShape(inner, child);
  }
}

export function parseSocialAnalyticsSnapshot(raw: unknown, now = new Date()): ParsedSocialAnalyticsSnapshot {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SocialWeeklyPlanInputError("That snapshot was not valid. Nothing was saved.");
  }
  rejectSecretAnalyticsShape(raw);
  const parsed = socialAnalyticsSnapshotIngestSchema.safeParse(raw);
  if (!parsed.success) throw new SocialWeeklyPlanInputError("That snapshot was not valid. Nothing was saved.");
  const input = parsed.data;
  let capturedAt = now;
  if (input.capturedAt) {
    capturedAt = new Date(input.capturedAt);
    const earliest = new Date("2015-01-01T00:00:00.000Z").getTime();
    if (Number.isNaN(capturedAt.getTime()) || capturedAt.getTime() < earliest || capturedAt.getTime() > now.getTime() + 24 * 60 * 60 * 1000) {
      throw new SocialWeeklyPlanInputError("That snapshot time is not valid. Nothing was saved.");
    }
  }
  const hasPeriod = Boolean(input.periodStart || input.periodEnd);
  if (input.baselineKind && input.cadence !== "baseline") {
    throw new SocialWeeklyPlanInputError("A weekly snapshot cannot be a historical or launch baseline. Nothing was saved.");
  }
  if (input.siteCode && input.platform !== "goatcounter") {
    throw new SocialWeeklyPlanInputError("A site code is only stored on a GoatCounter snapshot. Nothing was saved.");
  }
  const hasUtm = Boolean(input.utmSource || input.utmMedium || input.utmCampaign || input.utmContent);
  if (hasUtm && (!input.utmSource || !input.utmMedium || !input.utmCampaign)) {
    throw new SocialWeeklyPlanInputError("UTM attribution needs a source, medium, and campaign. Content is optional. Nothing was saved.");
  }
  if (input.cadence === "weekly" && (!input.periodStart || !input.periodEnd)) {
    throw new SocialWeeklyPlanInputError("A weekly snapshot needs a start and end date. Nothing was saved.");
  }
  if (hasPeriod && (!input.periodStart || !input.periodEnd || input.periodStart > input.periodEnd)) {
    throw new SocialWeeklyPlanInputError(input.periodStart && input.periodEnd && input.periodStart > input.periodEnd
      ? "The snapshot period ends before it starts. Nothing was saved."
      : "A snapshot period needs both a start and an end date. Nothing was saved.");
  }
  const note = input.note === undefined ? undefined : cleanCopy(input.note, 160);
  if (input.note !== undefined && !note) {
    throw new SocialWeeklyPlanInputError("That note cannot be stored. Nothing was saved.");
  }
  const metrics: SocialAnalyticsMetrics = { cadence: input.cadence };
  let counted = false;
  for (const key of ANALYTIC_COUNTS) {
    const value = input[key];
    if (value === undefined) continue;
    metrics[key] = value;
    counted = true;
  }
  if (input.periodStart && input.periodEnd) {
    metrics.periodStart = input.periodStart;
    metrics.periodEnd = input.periodEnd;
  }
  if (note) metrics.note = note;
  if (input.siteCode) metrics.siteCode = input.siteCode;
  if (input.baselineKind) metrics.baselineKind = input.baselineKind;
  if (input.utmSource && input.utmMedium && input.utmCampaign) {
    metrics.utmSource = input.utmSource;
    metrics.utmMedium = input.utmMedium;
    metrics.utmCampaign = input.utmCampaign;
    if (input.utmContent) metrics.utmContent = input.utmContent;
  }
  const checks = ["goatcounterHit", "utmCapture", "bioClickthrough"] as const;
  let checked = false;
  for (const key of checks) {
    const value = input[key];
    if (value === undefined) continue;
    metrics[key] = value;
    if (value === "pass" || value === "fail") checked = true;
  }
  if (!counted && !note && !checked) throw new SocialWeeklyPlanInputError("Record at least one count or a note. Nothing was saved.");
  return { platform: input.platform, capturedAt, metrics };
}

export function weeklyPlanApprovalNotice(): string {
  return APPROVAL_NOTICE;
}

export type SocialComposerSeed = {
  itemId: string;
  title: string;
  note: string;
  eventId: string | null;
  dueOn: string | null;
  planStatus: SocialWeeklyPlanView["status"];
};

/**
 * This week's plan items for the composer. Only the open band's current
 * week; an event id is kept only when the composer knows that show. Filling
 * the composer drafts nothing and posts nothing.
 */
export function socialComposerSeeds(
  list: Pick<SocialWeeklyPlanList, "artistId" | "currentWeekStart" | "plans"> | null | undefined,
  knownEventIds: readonly string[] = []
): SocialComposerSeed[] {
  if (!list) return [];
  const plan = list.plans.find((row) => row.artistId === list.artistId && row.weekStart === list.currentWeekStart && !row.unreadable);
  if (!plan) return [];
  const known = new Set(knownEventIds);
  return plan.items.map((item) => ({
    itemId: item.id,
    title: item.title,
    note: (item.idea || item.title).trim(),
    eventId: item.eventId && known.has(item.eventId) ? item.eventId : null,
    dueOn: item.dueOn,
    planStatus: plan.status
  }));
}
