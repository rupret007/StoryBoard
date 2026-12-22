/**
 * Dec 17, 2026 pre-launch analytics for Stalemate and Rad Dad.
 * This module records verified handoff facts and classifies pasted snapshots.
 * It does not call GoatCounter, Meta, YouTube, Metricool, or any other network.
 */
import type { SocialVoiceKey } from "./social";

export const PRELAUNCH_ANALYTICS_VERSION = "prelaunch_analytics_v1" as const;
export const PRELAUNCH_HANDOFF_DATE = "2026-12-17" as const;
export const PRELAUNCH_MARKETING_PRIORITY = "equal" as const;
export const PRELAUNCH_BLOCKER_OWNER = "AWAITING TRAVIS" as const;
export const PRELAUNCH_SNAPSHOT_READ_CAP = 200;

export const GOATCOUNTER_SITE_CODES = ["stalemate", "raddad"] as const;
export type GoatCounterSiteCode = (typeof GOATCOUNTER_SITE_CODES)[number];

export const PRELAUNCH_BASELINE_KINDS = ["historical_prelaunch", "launch_refresh"] as const;
export type PrelaunchBaselineKind = (typeof PRELAUNCH_BASELINE_KINDS)[number];

export const PRELAUNCH_CHECK_STATES = ["pass", "fail", "not_checked"] as const;
export type PrelaunchCheckState = (typeof PRELAUNCH_CHECK_STATES)[number];

export const PRELAUNCH_READINESS_STATUSES = ["completed", "pending_verification", "launch_blocking"] as const;
export type PrelaunchReadinessStatus = (typeof PRELAUNCH_READINESS_STATUSES)[number];

export const PRELAUNCH_UTM_PARAMETERS = ["utm_source", "utm_medium", "utm_campaign", "utm_content"] as const;
export const UTM_TOKEN = /^[a-z0-9_]{1,48}$/;

export const PRELAUNCH_CHECKLIST_IDS = [
  "goatcounter_hit",
  "utm_capture",
  "bio_linktree_clickthrough",
  "baseline_refresh_gate"
] as const;
export type PrelaunchChecklistId = (typeof PRELAUNCH_CHECKLIST_IDS)[number];

const STALEMATE_LINKTREE_HREF = "https://stalemate.band/?utm_source=instagram&utm_medium=bio&utm_campaign=sm_bio_linktree";

export class PrelaunchAnalyticsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrelaunchAnalyticsInputError";
  }
}

type CountField = "followers" | "subscribers";

type HistoricalCount = {
  platform: "facebook" | "instagram" | "youtube";
  field: CountField;
  count: number;
  accountRef: string;
};

type BandProfile = {
  voiceKey: "stalemate" | "rad_dad";
  label: "Stalemate" | "Rad Dad";
  marketingPriority: typeof PRELAUNCH_MARKETING_PRIORITY;
  siteCode: GoatCounterSiteCode;
  canonicalUrl: string;
  historicalCounts: readonly HistoricalCount[];
  website: string | null;
};

const STALEMATE: BandProfile = {
  voiceKey: "stalemate",
  label: "Stalemate",
  marketingPriority: PRELAUNCH_MARKETING_PRIORITY,
  siteCode: "stalemate",
  canonicalUrl: "https://stalemate.band",
  historicalCounts: [],
  website: "https://stalemate.band"
};

const RAD_DAD: BandProfile = {
  voiceKey: "rad_dad",
  label: "Rad Dad",
  marketingPriority: PRELAUNCH_MARKETING_PRIORITY,
  siteCode: "raddad",
  canonicalUrl: "https://raddadband.com",
  historicalCounts: [
    { platform: "facebook", field: "followers", count: 247, accountRef: "61581475409339" },
    { platform: "instagram", field: "followers", count: 516, accountRef: "@rad.dad.band" },
    { platform: "youtube", field: "subscribers", count: 15, accountRef: "@RadDadBand" }
  ],
  website: "https://raddadband.com"
};

const BANDS = [STALEMATE, RAD_DAD] as const;

export type PrelaunchBandSummary = {
  voiceKey: "stalemate" | "rad_dad";
  label: string;
  marketingPriority: typeof PRELAUNCH_MARKETING_PRIORITY;
  siteCode: GoatCounterSiteCode;
  canonicalUrl: string;
};

export type PrelaunchHistoricalBaseline = {
  id: string;
  platform: "facebook" | "instagram" | "youtube" | "website";
  kind: "historical_prelaunch";
  label: string;
  count: number | null;
  countLabel: "Followers" | "Subscribers" | null;
  accountRef: string | null;
  website: string | null;
  handoffDate: typeof PRELAUNCH_HANDOFF_DATE;
  preserved: true;
};

export type PrelaunchLaunchBaseline = {
  platform: string;
  kind: "launch_refresh";
  capturedAt: string;
  siteCode: GoatCounterSiteCode | null;
  followers: number | null;
  subscribers: number | null;
  landingArrivals: number | null;
};

export type PrelaunchReadinessItem = {
  id: string;
  title: string;
  status: PrelaunchReadinessStatus;
  statusLabel: string;
  detail: string;
  owner: typeof PRELAUNCH_BLOCKER_OWNER | null;
};

export type PrelaunchChecklistItem = PrelaunchReadinessItem & {
  id: PrelaunchChecklistId;
};

export type PrelaunchUtmConvention = {
  label: string;
  href: string;
  utmSource: "instagram";
  utmMedium: "bio";
  utmCampaign: "sm_bio_linktree";
  utmContent: null;
};

export type PrelaunchAnalyticsReport = {
  version: typeof PRELAUNCH_ANALYTICS_VERSION;
  handoffDate: typeof PRELAUNCH_HANDOFF_DATE;
  voiceKey: SocialVoiceKey;
  bandLabel: string;
  marketingPriority: typeof PRELAUNCH_MARKETING_PRIORITY | null;
  priorityNote: string;
  goatcounter: { siteCode: GoatCounterSiteCode; canonicalUrl: string } | null;
  utmParameters: readonly typeof PRELAUNCH_UTM_PARAMETERS[number][];
  utmConvention: PrelaunchUtmConvention | null;
  historicalBaselines: PrelaunchHistoricalBaseline[];
  launchBaselines: PrelaunchLaunchBaseline[];
  readiness: PrelaunchReadinessItem[];
  checklist: PrelaunchChecklistItem[];
  otherBands: PrelaunchBandSummary[];
  launchReady: boolean;
  externalReads: false;
  externalWrites: false;
  publishes: false;
  notice: string;
};

export type PrelaunchSnapshotInput = {
  platform: string;
  capturedAt: string;
  metrics: Record<string, string | number | undefined>;
};

const STATUS_LABEL: Record<PrelaunchReadinessStatus, string> = {
  completed: "Completed",
  pending_verification: "Pending verification",
  launch_blocking: "Launch blocking"
};

const NOTICE = "This is the Dec 17, 2026 pre-launch handoff plus snapshots recorded in BandDuder. Historical counts stay in place until a launch baseline is recorded. BandDuder did not call GoatCounter, Meta, YouTube, or Metricool.";

function statusLabel(status: PrelaunchReadinessStatus): string {
  return STATUS_LABEL[status];
}

function item(
  id: string,
  title: string,
  status: PrelaunchReadinessStatus,
  detail: string,
  owner: typeof PRELAUNCH_BLOCKER_OWNER | null = null
): PrelaunchReadinessItem {
  return { id, title, status, statusLabel: statusLabel(status), detail, owner };
}

export function listPrelaunchBands(): PrelaunchBandSummary[] {
  return BANDS.map(summarizeBand);
}

export function prelaunchBandForVoice(voiceKey: SocialVoiceKey): BandProfile | null {
  return BANDS.find((band) => band.voiceKey === voiceKey) ?? null;
}

export function prelaunchBandForSiteCode(siteCode: string): BandProfile | null {
  return BANDS.find((band) => band.siteCode === siteCode) ?? null;
}

function summarizeBand(band: BandProfile): PrelaunchBandSummary {
  return {
    voiceKey: band.voiceKey,
    label: band.label,
    marketingPriority: band.marketingPriority,
    siteCode: band.siteCode,
    canonicalUrl: band.canonicalUrl
  };
}

function historicalBaselinesFor(band: BandProfile): PrelaunchHistoricalBaseline[] {
  const counts = band.historicalCounts.map((row) => ({
    id: `${row.platform}_${row.field}`,
    platform: row.platform,
    kind: "historical_prelaunch" as const,
    label: row.platform === "facebook" ? "Facebook" : row.platform === "instagram" ? "Instagram" : "YouTube",
    count: row.count,
    countLabel: row.field === "followers" ? "Followers" as const : "Subscribers" as const,
    accountRef: row.accountRef,
    website: null,
    handoffDate: PRELAUNCH_HANDOFF_DATE,
    preserved: true as const
  }));
  if (!band.website || band.voiceKey !== "rad_dad") return counts;
  return [
    ...counts,
    {
      id: "website",
      platform: "website",
      kind: "historical_prelaunch",
      label: "Website",
      count: null,
      countLabel: null,
      accountRef: null,
      website: band.website,
      handoffDate: PRELAUNCH_HANDOFF_DATE,
      preserved: true
    }
  ];
}

function metricoolReadiness(record: { blogId: string; verifiedAt: string; verifiedBy: string } | null): PrelaunchReadinessItem {
  if (record?.blogId) {
    return item(
      "metricool",
      "Metricool connection",
      "completed",
      `Metricool blog ${record.blogId} is saved. Verified ${record.verifiedAt} by ${record.verifiedBy}. BandDuder did not call Metricool.`
    );
  }
  return item(
    "metricool",
    "Metricool connection",
    "launch_blocking",
    "No Metricool blog is saved for this band.",
    PRELAUNCH_BLOCKER_OWNER
  );
}

function readinessFor(
  band: BandProfile,
  metricool: { blogId: string; verifiedAt: string; verifiedBy: string } | null
): PrelaunchReadinessItem[] {
  const metricoolItem = metricoolReadiness(metricool);
  if (band.voiceKey === "stalemate") {
    return [
      item("ig_to_linktree", "Instagram bio opens Linktree", "completed", "@stalemate.punk opens Linktree. Verified Dec 17, 2026."),
      item("manic_link", "Manic tracked link", "completed", "The top tracked Manic link is live. Verified Dec 17, 2026."),
      item("meta_business_suite", "Meta Business Suite access", "completed", "Facebook Full, Instagram Partial, Portfolio Full. Verified Dec 17, 2026."),
      metricoolItem,
      item("goatcounter_site", "GoatCounter site code", "completed", "Site code stalemate for https://stalemate.band.")
    ];
  }
  return [
    item("facebook_baseline", "Facebook historical baseline", "completed", "247 followers. Page ID 61581475409339. Preserved until a launch baseline is recorded."),
    item("instagram_baseline", "Instagram historical baseline", "completed", "516 followers. @rad.dad.band. Preserved until a launch baseline is recorded."),
    item("youtube_baseline", "YouTube historical baseline", "completed", "15 subscribers. @RadDadBand. Preserved until a launch baseline is recorded."),
    item("facebook_website", "Facebook website link", "completed", "https://raddadband.com is on the Facebook page. Verified Dec 17, 2026."),
    item("youtube_website", "YouTube website link", "completed", "https://raddadband.com is on the YouTube channel. Verified Dec 17, 2026."),
    item("goatcounter_site", "GoatCounter site code", "completed", "Site code raddad for https://raddadband.com."),
    item("instagram_website", "Instagram website link", "launch_blocking", "The Instagram website link is not verified.", PRELAUNCH_BLOCKER_OWNER),
    item("facebook_instagram_admin", "Facebook and Instagram admin access", "launch_blocking", "Admin access is not verified.", PRELAUNCH_BLOCKER_OWNER),
    item("facebook_instagram_link", "Facebook to Instagram linkage", "launch_blocking", "The Facebook page is not linked to Instagram.", PRELAUNCH_BLOCKER_OWNER),
    metricoolItem
  ];
}

function wholeCount(value: string | number | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function siteCodeOf(metrics: PrelaunchSnapshotInput["metrics"]): GoatCounterSiteCode | null {
  return metrics.siteCode === "stalemate" || metrics.siteCode === "raddad" ? metrics.siteCode : null;
}

function latestCheck(snapshots: PrelaunchSnapshotInput[], key: "goatcounterHit" | "utmCapture" | "bioClickthrough"): "pass" | "fail" | null {
  const ordered = [...snapshots].sort((left, right) => right.capturedAt.localeCompare(left.capturedAt) || left.platform.localeCompare(right.platform));
  for (const row of ordered) {
    const value = row.metrics[key];
    if (value === "pass" || value === "fail") return value;
  }
  return null;
}

function checkDetail(base: string, state: "pass" | "fail" | null, blocked: boolean): { status: PrelaunchReadinessStatus; detail: string } {
  if (blocked) {
    return {
      status: "launch_blocking",
      detail: state
        ? `${base} A local check was recorded, and this dependency is still ${PRELAUNCH_BLOCKER_OWNER}.`
        : base
    };
  }
  if (state === "pass") {
    return { status: "completed", detail: `${base} A person recorded a pass in BandDuder. Nothing was fetched.` };
  }
  if (state === "fail") {
    return { status: "pending_verification", detail: `${base} The last recorded check failed. Nothing was fetched.` };
  }
  return { status: "pending_verification", detail: base };
}

function checklistFor(band: BandProfile | null, snapshots: PrelaunchSnapshotInput[]): PrelaunchChecklistItem[] {
  const site = band?.siteCode ?? "the band's site code";
  const hit = checkDetail(
    `Confirm a page view on GoatCounter site code ${site}. BandDuder does not call GoatCounter.`,
    band ? latestCheck(snapshots, "goatcounterHit") : null,
    false
  );
  const utmBase = band?.voiceKey === "stalemate"
    ? "Confirm GoatCounter stored utm_source=instagram, utm_medium=bio, and utm_campaign=sm_bio_linktree. utm_content is optional. BandDuder does not call GoatCounter."
    : "No canonical UTM campaign was in the Dec 17 handoff. Record utm_source, utm_medium, utm_campaign, and optional utm_content when a person checks GoatCounter. BandDuder does not call GoatCounter.";
  const utm = checkDetail(utmBase, band ? latestCheck(snapshots, "utmCapture") : null, false);
  const bioBlocked = band?.voiceKey === "rad_dad";
  const bioBase = band?.voiceKey === "stalemate"
    ? "Confirm a click from the Instagram bio through Linktree arrives with the Linktree UTM. The bio path itself was verified Dec 17. BandDuder does not call Linktree or GoatCounter."
    : bioBlocked
      ? `Instagram website link is ${PRELAUNCH_BLOCKER_OWNER}, so a bio click-through cannot be confirmed.`
      : "Save a Stalemate or Rad Dad voice before recording a bio click-through. BandDuder does not call Linktree or GoatCounter.";
  const bio = checkDetail(bioBase, band ? latestCheck(snapshots, "bioClickthrough") : null, bioBlocked);
  const gate = baselineGate(band, snapshots);
  return [
    { ...item("goatcounter_hit", "GoatCounter hit check", hit.status, hit.detail), id: "goatcounter_hit" },
    { ...item("utm_capture", "UTM capture check", utm.status, utm.detail), id: "utm_capture" },
    { ...item("bio_linktree_clickthrough", "Bio and Linktree click-through check", bio.status, bio.detail, bioBlocked ? PRELAUNCH_BLOCKER_OWNER : null), id: "bio_linktree_clickthrough" },
    { ...item("baseline_refresh_gate", "Baseline refresh gate", gate.status, gate.detail), id: "baseline_refresh_gate" }
  ];
}

function baselineGate(band: BandProfile | null, snapshots: PrelaunchSnapshotInput[]): { status: PrelaunchReadinessStatus; detail: string } {
  const refreshed = new Set(
    snapshots.filter((row) => row.metrics.baselineKind === "launch_refresh" && row.metrics.cadence !== "weekly").map((row) => row.platform)
  );
  if (!band) {
    return { status: "pending_verification", detail: "This workspace has no Stalemate or Rad Dad voice, so the baseline gate stays closed. Nothing was fetched." };
  }
  if (band.historicalCounts.length === 0) {
    return refreshed.size > 0
      ? { status: "completed", detail: "A launch baseline is recorded. No Dec 17 follower baseline was on file to replace." }
      : { status: "pending_verification", detail: "No historical follower baseline was in the Dec 17 handoff. Record a launch baseline when a person refreshes counts. BandDuder does not fetch them." };
  }
  const waiting = band.historicalCounts.filter((row) => !refreshed.has(row.platform));
  if (waiting.length === 0) {
    return { status: "completed", detail: "Launch baselines are recorded for Facebook, Instagram, and YouTube. The Dec 17 counts stay on the historical rows." };
  }
  const labels = waiting.map((row) => row.platform === "facebook" ? "Facebook" : row.platform === "instagram" ? "Instagram" : "YouTube");
  return {
    status: "pending_verification",
    detail: `Historical counts stay in place. Still waiting on a launch baseline for ${labels.join(", ")}. Nothing was fetched.`
  };
}

function launchBaselinesFor(snapshots: PrelaunchSnapshotInput[]): PrelaunchLaunchBaseline[] {
  const latest = new Map<string, PrelaunchSnapshotInput>();
  const ordered = [...snapshots].sort((left, right) => right.capturedAt.localeCompare(left.capturedAt));
  for (const row of ordered) {
    if (row.metrics.baselineKind !== "launch_refresh" || row.metrics.cadence === "weekly") continue;
    if (!latest.has(row.platform)) latest.set(row.platform, row);
  }
  return [...latest.values()].map((row) => ({
    platform: row.platform,
    kind: "launch_refresh" as const,
    capturedAt: row.capturedAt,
    siteCode: siteCodeOf(row.metrics),
    followers: wholeCount(row.metrics.followers),
    subscribers: wholeCount(row.metrics.subscribers),
    landingArrivals: wholeCount(row.metrics.landingArrivals)
  }));
}

function utmConventionFor(band: BandProfile | null): PrelaunchUtmConvention | null {
  if (band?.voiceKey !== "stalemate") return null;
  return {
    label: "Instagram bio via Linktree",
    href: STALEMATE_LINKTREE_HREF,
    utmSource: "instagram",
    utmMedium: "bio",
    utmCampaign: "sm_bio_linktree",
    utmContent: null
  };
}

export function buildPrelaunchAnalyticsReport(input: {
  voiceKey: SocialVoiceKey;
  snapshots?: PrelaunchSnapshotInput[];
  metricool?: { blogId: string; verifiedAt: string; verifiedBy: string } | null;
}): PrelaunchAnalyticsReport {
  const voiceKey = input.voiceKey === "stalemate" || input.voiceKey === "rad_dad" ? input.voiceKey : "unknown";
  const band = prelaunchBandForVoice(voiceKey);
  const snapshots = (input.snapshots ?? []).filter((row) => row && typeof row.platform === "string" && typeof row.capturedAt === "string");
  const readiness = band
    ? readinessFor(band, input.metricool ?? null)
    : [item("voice", "Band voice", "pending_verification", "No launch profile is configured for this band.")];
  const checklist = band ? checklistFor(band, snapshots) : [];
  const launchBlocking = [...readiness, ...checklist].some((row) => row.status === "launch_blocking");
  return {
    version: PRELAUNCH_ANALYTICS_VERSION,
    handoffDate: PRELAUNCH_HANDOFF_DATE,
    voiceKey,
    bandLabel: band?.label ?? "This band",
    marketingPriority: band?.marketingPriority ?? null,
    priorityNote: band ? "Stalemate and Rad Dad have equal marketing priority." : "No launch profile is configured for this band.",
    goatcounter: band ? { siteCode: band.siteCode, canonicalUrl: band.canonicalUrl } : null,
    utmParameters: [...PRELAUNCH_UTM_PARAMETERS],
    utmConvention: utmConventionFor(band),
    historicalBaselines: band ? historicalBaselinesFor(band) : [],
    launchBaselines: band ? launchBaselinesFor(snapshots) : [],
    readiness,
    checklist,
    otherBands: band ? BANDS.filter((row) => row.voiceKey !== voiceKey).map(summarizeBand) : [],
    launchReady: Boolean(band) && !launchBlocking,
    externalReads: false,
    externalWrites: false,
    publishes: false,
    notice: band ? NOTICE : "No launch baseline is available for this band."
  };
}

type BindableSnapshot = {
  platform: string;
  capturedAt: Date;
  metrics: Record<string, string | number | undefined>;
};

export function bindPrelaunchSnapshot<T extends BindableSnapshot>(parsed: T, voiceKey: SocialVoiceKey): T {
  const metrics = { ...parsed.metrics };
  if (metrics.siteCode !== undefined && parsed.platform !== "goatcounter") {
    throw new PrelaunchAnalyticsInputError("A site code is only stored on a GoatCounter snapshot. Nothing was saved.");
  }
  if (parsed.platform === "goatcounter" && metrics.siteCode === undefined && (voiceKey === "stalemate" || voiceKey === "rad_dad")) {
    metrics.siteCode = voiceKey === "stalemate" ? "stalemate" : "raddad";
  }
  if (metrics.siteCode !== undefined) {
    const band = prelaunchBandForSiteCode(String(metrics.siteCode));
    if (!band) throw new PrelaunchAnalyticsInputError("That GoatCounter site code is not part of this handoff. Nothing was saved.");
    if (voiceKey !== "stalemate" && voiceKey !== "rad_dad") {
      throw new PrelaunchAnalyticsInputError("Save a Stalemate or Rad Dad voice before recording that site code. Nothing was saved.");
    }
    if (band.voiceKey !== voiceKey) {
      throw new PrelaunchAnalyticsInputError("That GoatCounter site code belongs to the other band. Nothing was saved.");
    }
  }
  if (metrics.baselineKind === "historical_prelaunch") {
    assertHistoricalBaseline(voiceKey, parsed.platform, metrics);
  }
  return { ...parsed, metrics };
}

function assertHistoricalBaseline(voiceKey: SocialVoiceKey, platform: string, metrics: Record<string, string | number | undefined>): void {
  const band = prelaunchBandForVoice(voiceKey);
  const expected = band?.historicalCounts.find((row) => row.platform === platform);
  if (!expected) {
    throw new PrelaunchAnalyticsInputError("There is no Dec 17 historical baseline for that source. Record a launch baseline. Nothing was saved.");
  }
  const actual = metrics[expected.field];
  if (actual !== expected.count) {
    const noun = expected.field === "followers" ? "followers" : "subscribers";
    throw new PrelaunchAnalyticsInputError(`That count does not match the Dec 17 historical baseline of ${expected.count} ${noun}. Record a launch baseline, or leave the historical count unchanged. Nothing was saved.`);
  }
}

export function matchesStalemateLinktreeUtm(value: {
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
}): boolean {
  return value.utmSource === "instagram"
    && value.utmMedium === "bio"
    && value.utmCampaign === "sm_bio_linktree"
    && (value.utmContent == null || value.utmContent === "");
}

const SECRET_TEXT = /bearer\s|access_token|refresh_token|client_secret|api_key|[a-f0-9]{32,}/i;

export type UtmAttribution = {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  host: string | null;
  matchesStalemateLinktree: boolean;
  matchesLiveStalemateUrl: boolean;
};

/**
 * Reads UTM parameters from a link or query the person already has.
 * Does not fetch the link.
 */
export function readUtmAttribution(raw: string): UtmAttribution {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || SECRET_TEXT.test(trimmed)) {
    throw new PrelaunchAnalyticsInputError("That link cannot be read. Nothing was fetched.");
  }
  let host: string | null = null;
  let params: URLSearchParams;
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new PrelaunchAnalyticsInputError("That link cannot be read. Nothing was fetched.");
    }
    if (url.username || url.password || url.protocol === "javascript:" || url.protocol === "file:") {
      throw new PrelaunchAnalyticsInputError("That link cannot be read. Nothing was fetched.");
    }
    host = url.host;
    params = url.searchParams;
  } else if (/^[a-z0-9_=&%?.-]+$/i.test(trimmed)) {
    params = new URLSearchParams(trimmed.startsWith("?") ? trimmed.slice(1) : trimmed);
  } else {
    throw new PrelaunchAnalyticsInputError("That link cannot be read. Nothing was fetched.");
  }
  const read = (key: string) => {
    const value = params.get(key);
    if (value == null || value === "") return null;
    if (!UTM_TOKEN.test(value)) throw new PrelaunchAnalyticsInputError("That UTM value cannot be stored. Nothing was fetched.");
    return value;
  };
  const attribution = {
    utmSource: read("utm_source"),
    utmMedium: read("utm_medium"),
    utmCampaign: read("utm_campaign"),
    utmContent: read("utm_content")
  };
  const matches = matchesStalemateLinktreeUtm(attribution);
  return {
    ...attribution,
    host,
    matchesStalemateLinktree: matches,
    matchesLiveStalemateUrl: matches && host === "stalemate.band"
  };
}
