import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { readYouTubeRelease, storedAdapterMode, type SocialAdapterMode } from "@storyboard/shared";

type SocialReviewSource = {
  id: string;
  voiceKey: string;
  mediaAsset: { id: string; publicUrl: string; kind: string; storageKey?: string | null } | null;
  targets: Array<{
    id: string; platform: string; enabled: boolean; caption: string; title: string | null;
    tags: string[]; includeFacebookEvent: boolean; facebookEventName: string | null;
    facebookEventStartsAt?: Date | null; facebookEventPlace?: string | null; youtubeRelease?: unknown;
    account?: { externalAccountId: string; accountLabel: string; voiceKey: string; adapterMode?: unknown; status?: string } | null;
  }>;
};

/** Both the band and destination have to be live. A missing account mode is simulated. */
export function reviewedAccountMode(mode: SocialAdapterMode, account?: { adapterMode?: unknown } | null): SocialAdapterMode {
  return mode === "real" && storedAdapterMode(account?.adapterMode) === "real" ? "real" : "mock";
}

/** This check also runs for generic approvals and historical snapshots before any send. */
export function validateYouTubeBatch(targets: ReadonlyArray<{
  platform: string; enabled: boolean; youtubeRelease?: unknown; caption: string;
  youtubeMetadataHash?: string | undefined; youtubeSourceVideoId?: string | undefined;
  title?: string | null | undefined; tags?: string[] | undefined;
}>) {
  const enabled = targets.filter((target) => target.enabled);
  if (enabled.filter((target) => target.platform === "youtube").length > 1) {
    throw new BadRequestException("Choose one YouTube destination to avoid uploading twice.");
  }
  for (const target of enabled) {
    if (target.platform !== "youtube") {
      if (target.youtubeRelease != null) throw new BadRequestException("Only YouTube accepts a release choice.");
      continue;
    }
    const release = readYouTubeRelease(target.youtubeRelease);
    if (target.youtubeRelease != null && !release) throw new BadRequestException("Choose how YouTube should release this video.");
    if (release?.visibility === "schedule" && enabled.length > 1) {
      throw new BadRequestException("Schedule YouTube separately. Other destinations would post immediately.");
    }
    // Releasing a prior upload leaves its existing YouTube metadata unchanged.
    if (release?.sourceTargetId) continue;
    if (target.youtubeMetadataHash || target.youtubeSourceVideoId) {
      throw new BadRequestException("Choose the existing YouTube upload again before approving.");
    }
    const title = target.title?.trim() || Array.from(target.caption).slice(0, 100).join("");
    if (!title.trim() || Array.from(title).length > 100 || /[<>]/.test(title)) {
      throw new BadRequestException("Use a YouTube title of 1 to 100 characters without angle brackets.");
    }
    if (Buffer.byteLength(target.caption, "utf8") > 5000 || /[<>]/.test(target.caption)) {
      throw new BadRequestException("Use a YouTube description of up to 5,000 UTF-8 bytes without angle brackets.");
    }
    const tags = target.tags ?? [];
    // YouTube counts separators and adds quotes around tags containing spaces.
    const length = tags.reduce((n, tag) => n + Array.from(tag).length + (tag.includes(" ") ? 2 : 0), Math.max(0, tags.length - 1));
    if (length > 500 || tags.some((tag) => !tag.trim())) {
      throw new BadRequestException("Use nonempty YouTube tags totaling up to 500 characters, including separators and quotes.");
    }
  }
}

/** Binds the owner's displayed review to the exact original draft/destinations/mode. */
export function socialReviewFingerprint(post: SocialReviewSource, adapterMode: "mock" | "real") {
  return createHash("sha256").update(JSON.stringify({
    version: 2, postId: post.id, voiceKey: post.voiceKey, adapterMode,
    media: post.mediaAsset ? { id: post.mediaAsset.id, publicUrl: post.mediaAsset.publicUrl,
      kind: post.mediaAsset.kind, storageKey: post.mediaAsset.storageKey ?? null } : null,
    targets: [...post.targets].sort((a, b) => a.id.localeCompare(b.id)).map((target) => ({
      id: target.id, platform: target.platform, enabled: target.enabled, caption: target.caption,
      title: target.title, tags: target.tags, includeFacebookEvent: target.includeFacebookEvent,
      facebookEventName: target.facebookEventName,
      facebookEventStartsAt: target.facebookEventStartsAt?.toISOString() ?? null,
      facebookEventPlace: target.facebookEventPlace ?? null,
      ...(target.youtubeRelease ? { youtubeRelease: readYouTubeRelease(target.youtubeRelease) } : {}),
      account: target.account ? { externalAccountId: target.account.externalAccountId,
        accountLabel: target.account.accountLabel, voiceKey: target.account.voiceKey,
        mode: reviewedAccountMode(adapterMode, target.account), status: target.account.status ?? null } : null
    }))
  })).digest("hex");
}

export function recordedSocialReviewFingerprint(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = (payload as Record<string, unknown>).reviewFingerprint;
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null;
}
