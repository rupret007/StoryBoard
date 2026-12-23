import { z } from "zod";
import { formatRecordedShowTime } from "../recorded-show-time";
import { resolveYouTubeRelease, youtubeReleaseSchema, type YouTubeRelease } from "../schemas/youtube-release";

/** Permission needed to read and change an existing video. Upload-only logins must reconnect. */
export const YOUTUBE_MANAGE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

export function hasYouTubeManageScope(scopes: readonly string[] | null | undefined): boolean {
  return Boolean(scopes?.includes(YOUTUBE_MANAGE_SCOPE));
}

/** What YouTube itself reported on the last read. Never written from the request alone. */
export const youtubeReceiptSchema = z.object({
  version: z.literal(1),
  videoId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  channelId: z.string().min(1).max(128),
  state: z.enum(["private", "scheduled", "unlisted", "public", "processing", "failed", "missing"]),
  checkedAt: z.string().datetime(),
  publishAt: z.string().datetime().optional(),
  publishedAt: z.string().datetime().optional(),
  /** YouTube is still processing the file, whatever its visibility. */
  processing: z.boolean(),
  madeForKids: z.boolean().nullable(),
  title: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  metadataHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  neverPublished: z.boolean(),
  /** Evidence can be shown even if it does not satisfy the approved action. */
  approvalMismatch: z.boolean().optional(),
  /** A legacy title/time match has no verified video identity. */
  matched: z.boolean(),
  restrictions: z.array(z.string()),
  watchPage: z.enum(["reachable", "unconfirmed", "not_checked"])
});
export type YouTubeReceipt = z.infer<typeof youtubeReceiptSchema>;

export type YouTubeReceiptTarget = {
  platform?: string | null | undefined;
  externalPostId?: string | null | undefined;
  youtubeReceipt?: unknown;
};

/** A receipt counts only for the exact video recorded on this target. */
export function readYouTubeReceipt(target: YouTubeReceiptTarget): YouTubeReceipt | null {
  if (target.platform !== "youtube") return null;
  const parsed = youtubeReceiptSchema.safeParse(target.youtubeReceipt);
  return parsed.success && parsed.data.videoId === target.externalPostId?.trim() ? parsed.data : null;
}

/** Displayed status for a provider receipt. A passed schedule is never assumed to be public. */
export function youtubeReceiptStatus(receipt: Pick<YouTubeReceipt, "state" | "publishAt" | "approvalMismatch"> & { matched?: boolean }, now = Date.now()): string {
  if (receipt.matched || receipt.approvalMismatch) return "unknown";
  switch (receipt.state) {
    case "public": return "posted";
    case "private": return "private_upload";
    case "unlisted": return "youtube_unlisted";
    case "scheduled":
      return receipt.publishAt && Date.parse(receipt.publishAt) > now ? "youtube_scheduled" : "youtube_release_due";
    case "processing": return "processing";
    case "failed": return "failed";
    case "missing": return "unknown";
  }
}

export function youtubeAudienceLabel(madeForKids: boolean | null | undefined): string {
  return madeForKids === true ? "Made for kids" : madeForKids === false ? "Not made for kids" : "Not reported by YouTube";
}

function when(instant: string, timeZone?: string | null) {
  const zone = timeZone?.trim() || "UTC";
  return `${formatRecordedShowTime(instant, zone)} (${zone})`;
}

/** The confirmed time and check time, in the zone the owner approved. */
export function youtubeReceiptDetail(
  receipt: Pick<YouTubeReceipt, "state" | "publishAt" | "publishedAt" | "checkedAt" | "processing" | "approvalMismatch"> & { matched?: boolean },
  timeZone?: string | null
): string {
  if (receipt.matched) return "The upload ID is unverified. Check YouTube Studio before taking action.";
  const parts: string[] = [];
  if (receipt.approvalMismatch) parts.push("The result differs from your approval. Check YouTube Studio now.");
  if (receipt.state === "scheduled" && receipt.publishAt) parts.push(`YouTube has the release set for ${when(receipt.publishAt, timeZone)}.`);
  if (receipt.state === "public" && receipt.publishedAt) parts.push(`Public since ${when(receipt.publishedAt, timeZone)}.`);
  if (receipt.processing) parts.push("YouTube is still processing the video.");
  parts.push(`Checked ${when(receipt.checkedAt, timeZone)}.`);
  return parts.join(" ");
}

export function readYouTubeRelease(value: unknown): YouTubeRelease | null {
  const parsed = youtubeReleaseSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** True when the choice needs an owner's own decision. A private new upload is the unchanged default. */
export function youtubeReleaseNeedsOwner(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  const release = readYouTubeRelease(value);
  return !release || release.visibility !== "private" || Boolean(release.sourceTargetId);
}

function releaseKey(value: unknown): string {
  if (value === undefined || value === null) return JSON.stringify(["private", null, null, null]);
  const release = readYouTubeRelease(value);
  if (!release) return "invalid";
  const schedule = release.visibility === "schedule" ? release : null;
  return JSON.stringify([release.visibility, release.sourceTargetId ?? null, schedule?.local ?? null, schedule?.timeZone ?? null]);
}

/** Order-independent comparison. JSONB does not keep key order. */
export function sameYouTubeRelease(left: unknown, right: unknown): boolean {
  const key = releaseKey(left);
  return key !== "invalid" && key === releaseKey(right);
}

export type YouTubeReleaseSummary = {
  action: string;
  /** Local date, time and zone. Null unless the release is scheduled. */
  when: string | null;
  problem: string | null;
};

const ACTION: Record<YouTubeRelease["visibility"], string> = {
  private: "Keep private",
  unlisted: "Keep unlisted. Anyone with the link can watch",
  public: "Publish publicly now",
  schedule: "Schedule a public release"
};

/** The exact words an owner reviews before Approve and Execute. */
export function describeYouTubeRelease(value: unknown, now = Date.now()): YouTubeReleaseSummary {
  const release = value === undefined || value === null ? { visibility: "private" as const } : readYouTubeRelease(value);
  if (!release) {
    // A schedule stays named while its date is still being filled in.
    const unfinished = typeof value === "object" && value !== null && "visibility" in value && value.visibility === "schedule";
    return { action: unfinished ? ACTION.schedule : "Release choice needs review", when: null, problem: "Choose a complete date, time and time zone." };
  }
  const action = ACTION[release.visibility];
  if (release.visibility !== "schedule") return { action, when: null, problem: null };
  try {
    const resolved = resolveYouTubeRelease(release, now);
    return { action, when: "publishAt" in resolved ? when(resolved.publishAt, release.timeZone) : null, problem: null };
  } catch (error) {
    return { action, when: null, problem: error instanceof Error ? error.message : "Choose a future YouTube release time." };
  }
}
