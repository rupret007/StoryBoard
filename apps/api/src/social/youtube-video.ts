import { createHash } from "node:crypto";
import { readYouTubeReceipt, type YouTubeReceipt, type YouTubeRelease } from "@storyboard/shared";

type Json = Record<string, unknown>;

function record(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function instant(value: unknown): string | undefined {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

/** Fixed wording only. Provider bodies can echo tokens and request URLs. */
export const YOUTUBE_MESSAGES = {
  reconnect: "Reconnect YouTube and allow it to manage videos. Nothing was changed.",
  channel_mismatch: "The connected YouTube channel is not the approved channel. Nothing was changed.",
  expired: "The approved release time has passed. Nothing was changed. Draft a new release with a future time.",
  expired_upload: "The release time passed during the upload, so BandDuder stopped before the last part. Check YouTube Studio for an unfinished upload.",
  stale_review: "The approved release no longer matches its review. Nothing was changed. Review it again.",
  source_unavailable: "That private upload is in use or no longer eligible. Nothing was changed.",
  source_missing: "YouTube did not return that video. Nothing was changed.",
  drifted: "The video's details or audience changed on YouTube after review. Nothing was changed. Check it and approve again.",
  not_private: "That video is not private, already has a schedule, or was published before. Nothing was changed.",
  quota: "YouTube's limit was reached. Nothing was changed.",
  invalid_time: "YouTube refused the release time. Nothing was changed.",
  rejected: "YouTube refused this change. Check the channel for restrictions. Nothing was changed.",
  unreachable: "YouTube could not be reached before the change. Nothing was changed.",
  unconfirmed: "YouTube has not confirmed the approved release. Use Check YouTube. Do not upload the video again.",
  not_applied: "YouTube reports a different video details, visibility or time than approved. Check YouTube Studio.",
  processing_failed: "YouTube received the video but could not process it, or removed it. Check YouTube Studio.",
  upload_unverified: "No verified upload ID was recorded. Check YouTube Studio. Do not upload again.",
  incomplete: "YouTube did not return the current video settings. Check the video in Studio before changing visibility."
} as const;
export type YouTubeMessageCode = keyof typeof YOUTUBE_MESSAGES;

const SAFE_MESSAGES: ReadonlySet<string> = new Set(Object.values(YOUTUBE_MESSAGES));

/** Lets a fixed YouTube message through to the browser. Anything else stays server-side. */
export function safeYouTubeMessage(value: string | null | undefined): string | null {
  return value && SAFE_MESSAGES.has(value) ? value : null;
}

export function youtubeErrorCode(status: number, data: unknown): YouTubeMessageCode {
  const errors = record(record(data).error).errors;
  const reason = Array.isArray(errors) ? text(record(errors[0]).reason) : "";
  if (["quotaExceeded", "rateLimitExceeded", "userRateLimitExceeded", "uploadLimitExceeded", "dailyLimitExceeded"].includes(reason)) return "quota";
  if (reason === "invalidPublishAt") return "invalid_time";
  if (status === 401 || ["insufficientPermissions", "authError", "youtubeSignupRequired"].includes(reason)) return "reconnect";
  return status >= 500 ? "unreachable" : "rejected";
}

export type YouTubeReleaseInput = {
  visibility: YouTubeRelease["visibility"];
  publishAt?: string | undefined;
  source?: { videoId: string; metadataHash: string; madeForKids: boolean; publishedAt: string } | undefined;
};

export function releaseExpired(release: YouTubeReleaseInput | undefined, now = Date.now()): boolean {
  return Boolean(release && release.visibility === "schedule" &&
    !(release.publishAt && Date.parse(release.publishAt) > now));
}

/** YouTube schedules only a private video, so a scheduled release is written as private plus publishAt. */
export function requestedStatus(release: YouTubeReleaseInput | undefined): { privacyStatus: string; publishAt?: string } {
  if (!release) return { privacyStatus: "private" };
  if (release.visibility !== "schedule") return { privacyStatus: release.visibility };
  if (!release.publishAt) throw new Error("A scheduled release needs a time.");
  return { privacyStatus: "private", publishAt: release.publishAt };
}

const WRITABLE_STATUS = ["embeddable", "license", "publicStatsViewable", "selfDeclaredMadeForKids", "containsSyntheticMedia"] as const;

/** A partial read cannot authorize replacing the entire status part.
 * YouTube may omit the optional synthetic media declaration when it was never set. */
export function completeYouTubeStatus(item: unknown): boolean {
  const status = record(record(item).status);
  return (status.license === "youtube" || status.license === "creativeCommon") &&
    typeof status.embeddable === "boolean" && typeof status.publicStatsViewable === "boolean" &&
    typeof status.selfDeclaredMadeForKids === "boolean" &&
    (status.containsSyntheticMedia === undefined || typeof status.containsSyntheticMedia === "boolean");
}

function writableStatus(status: Json): Json {
  return Object.fromEntries(WRITABLE_STATUS.filter((key) => status[key] !== undefined).map((key) => [key, status[key]]));
}

/** videos.update replaces the whole status part. Send back every writable value that was read. */
export function youtubeStatusUpdate(item: unknown, release: YouTubeReleaseInput): Json {
  return { ...writableStatus(record(record(item).status)), ...requestedStatus(release) };
}

export function youtubeUploadSnippet(input: { caption: string; title?: string | undefined; tags?: string[] | undefined }) {
  return {
    title: input.title?.trim() || Array.from(input.caption).slice(0, 100).join(""),
    description: input.caption.slice(0, 5000),
    tags: input.tags ?? []
  };
}

function restrictionsFor(status: Json, content: Json): string[] {
  const found: string[] = [];
  const reason = (value: unknown) => /^[A-Za-z]{1,40}$/.test(text(value)) ? ` (${text(value)})` : "";
  if (status.uploadStatus === "failed") found.push("Processing failed" + reason(status.failureReason));
  if (status.uploadStatus === "rejected") found.push("Rejected by YouTube" + reason(status.rejectionReason));
  if (status.uploadStatus === "deleted") found.push("Deleted on YouTube");
  const region = record(content.regionRestriction);
  if (Array.isArray(region.blocked) && region.blocked.length) found.push(`Playback blocked in ${region.blocked.length} countries or regions`);
  if (Array.isArray(region.allowed)) found.push(`Playback allowed in only ${region.allowed.length} countries or regions`);
  if (record(content.contentRating).ytRating === "ytAgeRestricted") found.push("Age restricted");
  if (status.embeddable === false) found.push("Embedding is off");
  return found;
}

export type YouTubePrior = { publishedAt?: string | undefined; neverPublished: boolean };
export type YouTubeUploadWindow = { from: number; to: number };

function insideWindow(value: string | undefined, window: YouTubeUploadWindow | undefined): boolean {
  const at = value ? Date.parse(value) : Number.NaN;
  return Boolean(window) && at >= window!.from && at <= window!.to;
}

/**
 * Reads one videos.list resource. YouTube has no "was public once" flag, but
 * publishedAt equals the upload time until a video is first published, so a
 * moved publishedAt marks it as published before.
 */
export function readYouTubeVideo(item: unknown, options: {
  prior?: YouTubePrior | undefined;
  window?: YouTubeUploadWindow | undefined;
  matched?: boolean | undefined;
  now?: number | undefined;
} = {}): YouTubeReceipt | null {
  const source = record(item);
  const snippet = record(source.snippet);
  const status = record(source.status);
  const videoId = text(source.id);
  const channelId = text(snippet.channelId);
  const privacy = text(status.privacyStatus);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(videoId) || !channelId || !["private", "unlisted", "public"].includes(privacy)) return null;
  const publishAt = instant(status.publishAt);
  const publishedAt = instant(snippet.publishedAt);
  const uploadStatus = text(status.uploadStatus);
  if (!["failed", "rejected", "deleted", "processed", "uploaded"].includes(uploadStatus) ||
      (status.publishAt !== undefined && !publishAt)) return null;
  const state: YouTubeReceipt["state"] = ["failed", "rejected", "deleted"].includes(uploadStatus) ? "failed"
    : privacy === "public" ? uploadStatus === "processed" ? "public" : "processing"
    : privacy === "unlisted" ? "unlisted" : publishAt ? "scheduled" : "private";
  const audience = status.selfDeclaredMadeForKids ?? status.madeForKids;
  const madeForKids = typeof audience === "boolean" ? audience : null;
  const tags = Array.isArray(snippet.tags) ? snippet.tags.filter((tag): tag is string => typeof tag === "string") : [];
  const neverPublished = privacy === "private" && Boolean(publishedAt) && (options.prior?.publishedAt
    ? options.prior.neverPublished && options.prior.publishedAt === publishedAt
    : insideWindow(publishedAt, options.window));
  const metadataHash = createHash("sha256").update(JSON.stringify([
    text(snippet.title), text(snippet.description), tags, text(snippet.categoryId),
    text(snippet.defaultLanguage), text(snippet.defaultAudioLanguage), madeForKids,
    WRITABLE_STATUS.map((key) => status[key] ?? null)
  ])).digest("hex");
  return {
    version: 1, videoId, channelId, state,
    checkedAt: new Date(options.now ?? Date.now()).toISOString(),
    ...(publishAt ? { publishAt } : {}), ...(publishedAt ? { publishedAt } : {}),
    processing: uploadStatus === "uploaded",
    madeForKids, title: text(snippet.title), description: text(snippet.description), tags, metadataHash,
    neverPublished, matched: options.matched === true,
    restrictions: restrictionsFor(status, record(source.contentDetails)), watchPage: "not_checked"
  };
}

/** Did YouTube apply exactly what was approved? */
export function releaseMatches(release: YouTubeReleaseInput | undefined, receipt: YouTubeReceipt): boolean {
  if (receipt.matched || receipt.approvalMismatch) return false;
  switch (release?.visibility ?? "private") {
    case "private": return receipt.state === "private";
    case "unlisted": return receipt.state === "unlisted";
    case "public": return receipt.state === "public" || receipt.state === "processing";
    case "schedule": return Boolean(release?.publishAt) &&
      receipt.publishAt === release?.publishAt && receipt.state === "scheduled";
  }
}

/** After a schedule fires YouTube may drop publishAt, so a public video satisfies it. */
export function reconciledReleaseMatches(release: YouTubeReleaseInput | undefined, receipt: YouTubeReceipt): boolean {
  if (releaseMatches(release, receipt)) return true;
  if (receipt.matched || receipt.approvalMismatch || release?.visibility !== "schedule" ||
      !release.publishAt || !receipt.publishedAt || !["public", "processing"].includes(receipt.state)) return false;
  const due = Date.parse(release.publishAt);
  const published = Date.parse(receipt.publishedAt);
  return (!receipt.publishAt || receipt.publishAt === release.publishAt) &&
    due <= published && published <= Date.parse(receipt.checkedAt);
}

/** Existing database status for a provider state. No new enum values, so an older API can still read the row. */
export function storedYouTubeStatus(receipt: YouTubeReceipt) {
  switch (receipt.state) {
    case "public": return "posted" as const;
    case "processing": return "processing" as const;
    case "failed": return "failed" as const;
    case "missing": return "unknown" as const;
    default: return "private_upload" as const;
  }
}

export type YouTubeSourceRow = {
  id: string;
  platform: string;
  status: string;
  externalPostId: string | null;
  youtubeReceipt?: unknown;
  youtubeSourceTargetId?: string | null;
  post: { artistId: string };
  account: { artistId: string; platform: string; status: string; externalAccountId: string } | null;
  sendLogs: ReadonlyArray<{
    artistId: string; targetId: string | null; platform: string; adapterMode: string; outcome: string;
    accountExternalId: string | null; externalPostId: string | null;
  }>;
};

/**
 * A prior upload is reusable only when BandDuder itself sent it, live, for this
 * band to this channel, and the last read says private and never published.
 */
export function youtubeSourceState(row: YouTubeSourceRow, artistId: string, claimed: boolean): "eligible" | "needs_check" | "ineligible" {
  const log = row.sendLogs[0];
  const account = row.account;
  if (claimed || row.platform !== "youtube" || row.status !== "private_upload" || !row.externalPostId ||
      row.post.artistId !== artistId || !account || account.artistId !== artistId || account.platform !== "youtube" ||
      account.status !== "active" || !log || log.artistId !== artistId || log.targetId !== row.id ||
      log.platform !== "youtube" || log.adapterMode !== "real" || log.accountExternalId !== account.externalAccountId ||
      (log.externalPostId !== null && log.externalPostId !== row.externalPostId)) return "ineligible";
  const receipt = readYouTubeReceipt(row);
  // Only a receipt that recorded the video ID at send time can stand in for a missing readback.
  if (!receipt) return log.outcome === "private_upload" && log.externalPostId === row.externalPostId ? "needs_check" : "ineligible";
  // An interrupted visibility change logs no ID, but its claimed source names the exact video.
  const sameVideo = log.externalPostId === row.externalPostId || (log.externalPostId === null && Boolean(row.youtubeSourceTargetId));
  if (receipt.approvalMismatch || receipt.matched || receipt.channelId !== account.externalAccountId || receipt.state !== "private" ||
      !receipt.neverPublished || !sameVideo) return "ineligible";
  return receipt.metadataHash && receipt.publishedAt && receipt.madeForKids !== null ? "eligible" : "ineligible";
}
