"use client";

import {
  describeYouTubeRelease,
  youtubeAudienceLabel,
  youtubeReceiptDetail,
  type YouTubeRelease
} from "@storyboard/shared";
import { useState } from "react";
import type { scopedApiFetch } from "@/lib/api";
import type { SocialPost, SocialTarget } from "./social-client";

export type YouTubeUpload = {
  targetId: string;
  postId: string;
  needsCheck: boolean;
  channel: string;
  channelId: string;
  title: string;
  caption: string;
  tags: string[];
  madeForKids: boolean | null;
  metadataHash: string | null;
  uploadedAt: string;
  restrictions: string[];
};

const CHOICES: Array<{ visibility: YouTubeRelease["visibility"]; label: string; detail: string }> = [
  { visibility: "private", label: "Keep private", detail: "Only you and people you choose can watch." },
  { visibility: "unlisted", label: "Keep unlisted", detail: "Anyone with the link can watch." },
  { visibility: "public", label: "Publish publicly now", detail: "Make it public as soon as YouTube is ready." },
  { visibility: "schedule", label: "Schedule a public release", detail: "YouTube only. Stays private until the time you pick." }
];

const ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix",
  "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "UTC"];
const DEFAULT_ZONE = "America/Chicago";

type ReviewOptions = {
  live: boolean;
  canManageVideos: boolean;
  otherDestinations: string[];
};

export function descriptionBytes(caption: string) {
  return new TextEncoder().encode(caption).length;
}

/** All checks apply to the current form, including unsaved destination changes. */
export function youtubeReleaseProblem(
  target: SocialTarget, media: SocialPost["media"], options?: ReviewOptions
): string | null {
  if (target.platform !== "youtube" || !target.enabled) return null;
  const release = target.youtubeRelease ?? { visibility: "private" };
  if (options?.live && !options.canManageVideos) {
    return "Reconnect YouTube before uploading or changing video visibility.";
  }
  if (target.youtubeChoosingUpload || (release.sourceTargetId && !target.youtubeMetadataHash)) {
    return "Choose a private upload and wait for YouTube to verify it.";
  }
  const { problem } = describeYouTubeRelease(release);
  if (problem) return problem;
  if (release.visibility === "schedule" && options?.otherDestinations.length) {
    return "Schedule YouTube separately. Other destinations would post immediately.";
  }
  if (release.sourceTargetId) return null;
  if ((options?.live || release.visibility !== "private") &&
      (media?.kind !== "video" || !media.publicUrl.startsWith("/social/media/"))) {
    return "Attach a finished video file, or choose an existing private upload.";
  }
  const title = target.title?.trim() || Array.from(target.caption).slice(0, 100).join("");
  if (!title.trim() || Array.from(title).length > 100 || /[<>]/.test(title)) {
    return "Use a YouTube title of 1 to 100 characters without angle brackets.";
  }
  if (descriptionBytes(target.caption) > 5000 || /[<>]/.test(target.caption)) {
    return "Use a YouTube description of up to 5,000 UTF-8 bytes without angle brackets.";
  }
  const tagLength = target.tags.reduce((n, tag) => n + Array.from(tag).length + (tag.includes(" ") ? 2 : 0),
    Math.max(0, target.tags.length - 1));
  if (tagLength > 500 || target.tags.length > 15 || target.tags.some((tag) => !tag.trim() || tag.trim().length > 40)) {
    return "Choose a caption with up to 15 tags of 1 to 40 characters each, totaling at most 500 including separators and quotes.";
  }
  return null;
}

export function youtubeResultUnconfirmed(target: SocialTarget) {
  return target.status === "unknown" || target.status === "simulated" || target.youtube?.approvalMismatch === true;
}

export function youtubeResultDetail(target: SocialTarget) {
  const receipt = target.youtube;
  if (!receipt) return "";
  if (receipt.approvalMismatch) return "The result differs from your approval. Check YouTube Studio now.";
  if (youtubeResultUnconfirmed(target)) return "YouTube delivery is unconfirmed. Check the video before another attempt.";
  return youtubeReceiptDetail({
    state: receipt.state, checkedAt: receipt.checkedAt, processing: receipt.processing,
    publishAt: receipt.publishAt ?? undefined, publishedAt: receipt.publishedAt ?? undefined
  }, target.youtubeRelease?.visibility === "schedule" ? target.youtubeRelease.timeZone : null);
}

/** One line for the Approve button. Null keeps the button unchanged for an ordinary private upload. */
export function youtubeDecisionLine(target: SocialTarget | undefined): string | null {
  if (!target?.enabled || !target.youtubeRelease) return null;
  if (target.youtubeRelease.visibility === "private" && !target.youtubeRelease.sourceTargetId) return null;
  const summary = describeYouTubeRelease(target.youtubeRelease);
  return ["YouTube", target.accountLabel ?? "No connected channel", summary.action, summary.when].filter(Boolean).join(" · ");
}

export function YouTubeReleasePanel({
  api,
  post,
  target,
  original,
  editable,
  live,
  canManageVideos,
  otherDestinations = [],
  onYouTubeOnly,
  connectHref,
  canCheck,
  onChange,
  onChecked
}: {
  api: ReturnType<typeof scopedApiFetch>;
  post: SocialPost;
  target: SocialTarget;
  original: SocialTarget | undefined;
  editable: boolean;
  live: boolean;
  canManageVideos: boolean;
  otherDestinations?: string[];
  onYouTubeOnly: () => void;
  connectHref: string | null;
  canCheck: boolean;
  onChange: (patch: Partial<SocialTarget>) => void;
  onChecked: (post: SocialPost) => void;
}) {
  const [uploads, setUploads] = useState<YouTubeUpload[] | null>(null);
  const existing = Boolean(target.youtubeChoosingUpload || target.youtubeRelease?.sourceTargetId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const release: YouTubeRelease = target.youtubeRelease ?? { visibility: "private" };
  const sourceId = release.sourceTargetId;
  const summary = describeYouTubeRelease(target.youtubeRelease);
  const problem = editable ? youtubeReleaseProblem(target, post.media, { live, canManageVideos, otherDestinations }) : null;
  const reconnect = live && !canManageVideos && (editable || canCheck);
  const currentUpload = uploads?.find((row) => row.targetId === sourceId);
  const name = `youtube-release-${target.id}`;
  const receipt = target.youtube ?? null;
  // Use a fixed YouTube origin. An unlisted ID is a usable link, so require
  // processed public readback and a matching, completed live target first.
  const watchUrl = live && !editable && target.enabled && target.status === "posted" &&
    receipt?.state === "public" && receipt.processing === false && !youtubeResultUnconfirmed(target) &&
    target.externalPostId && /^[a-zA-Z0-9_-]{1,64}$/.test(target.externalPostId)
    ? "https://www.youtube.com/watch?v=" + target.externalPostId : null;
  // BandDuder marks a new upload "not made for kids". A reused video keeps YouTube's own setting.
  const madeForKids = receipt ? receipt.madeForKids : sourceId ? target.youtubeAudience ?? null : false;

  function choose(visibility: YouTubeRelease["visibility"]) {
    const source = sourceId ? { sourceTargetId: sourceId } : {};
    onChange({ youtubeRelease: visibility === "schedule"
      ? { ...source, visibility, local: "", timeZone: DEFAULT_ZONE }
      : { ...source, visibility } });
  }

  function withSource(sourceTargetId: string | undefined): YouTubeRelease {
    const source = sourceTargetId ? { sourceTargetId } : {};
    return release.visibility === "schedule"
      ? { ...source, visibility: "schedule", local: release.local, timeZone: release.timeZone }
      : { ...source, visibility: release.visibility };
  }

  function startNewUpload() {

    setError("");
    onChange({
      youtubeChoosingUpload: false, youtubeRelease: { visibility: "private" }, youtubeMetadataHash: undefined, youtubeAudience: undefined,
      ...(original ? { caption: original.caption, title: original.title, tags: original.tags } : {})
    });
  }

  async function listUploads() {
    const result = await api<{ uploads: YouTubeUpload[] }>("/social/youtube/uploads");
    const matches = result.uploads.filter((row) => row.channelId && row.channelId === target.accountExternalId);
    setUploads(matches);
    return matches;
  }

  async function startExisting() {
    // Block the parent approval immediately, even if the list is empty or a request fails.
    onChange({ youtubeChoosingUpload: true, youtubeRelease: { visibility: "private" }, youtubeMetadataHash: undefined });
    setError("");
    setBusy(true);
    try {
      await listUploads();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Saved uploads could not be loaded. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  // Reads the video from YouTube first, so the owner reviews its current details.
  async function pick(targetId: string) {
    onChange({ youtubeChoosingUpload: true, youtubeMetadataHash: undefined });
    setBusy(true);
    setError("");
    try {
      const chosen = (uploads ?? await listUploads()).find((row) => row.targetId === targetId);
      if (!chosen) throw new Error("This saved upload is no longer available. Check the channel before continuing.");
      await api<SocialPost>(`/social/posts/${encodeURIComponent(chosen.postId)}/youtube-check`, { method: "POST", json: { targetId } });
      const current = (await listUploads()).find((row) => row.targetId === targetId);
      if (!current?.metadataHash || current.needsCheck || typeof current.madeForKids !== "boolean") {
        throw new Error("YouTube could not confirm this private upload and its audience. Choose another video or check YouTube Studio.");
      }
      onChange({
        youtubeChoosingUpload: false, youtubeRelease: withSource(targetId), youtubeMetadataHash: current.metadataHash, youtubeAudience: current.madeForKids,
        title: current.title, caption: current.caption, tags: current.tags
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That video could not be checked. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setBusy(true);
    setError("");
    try {
      onChecked(await api<SocialPost>(`/social/posts/${encodeURIComponent(post.id)}/youtube-check`, {
        method: "POST", json: { targetId: target.id }
      }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "YouTube could not be checked. Nothing was sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 min-w-0 space-y-4" data-testid="youtube-release">
      {editable ? (
        <>
          {!live ? (
            <p className="text-sm text-[var(--text-secondary)]" data-testid="youtube-simulation">
              YouTube simulation only. Nothing will upload, publish or schedule on this channel.
            </p>
          ) : null}
          {live ? (
            <fieldset className="min-w-0 space-y-1" disabled={busy}>
              <legend className="sb-label">YouTube video</legend>
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input type="radio" name={`${name}-video`} checked={!existing} onChange={startNewUpload} />
                <span>Upload the attached video</span>
              </label>
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input type="radio" name={`${name}-video`} checked={existing} disabled={!canManageVideos} onChange={() => void startExisting()} />
                <span>Use a private upload already on this channel</span>
              </label>
              {sourceId && !target.youtubeMetadataHash && !busy ? (
                <button className="sb-btn-secondary min-h-11" type="button" disabled={!canManageVideos}
                  onClick={() => void pick(sourceId)}>Verify saved upload</button>
              ) : null}
              {busy ? <p role="status" className="text-sm text-[var(--text-muted)]">Checking saved uploads…</p> : null}
              {existing && uploads && !uploads.length ? (
                <p className="text-sm text-[var(--text-secondary)]">No private upload from BandDuder is available for this channel.</p>
              ) : null}
              {existing && uploads?.length ? (
                <label className="block">
                  <span className="sb-label">Private upload</span>
                  <select className="sb-select mt-1 min-w-0 max-w-full" aria-label="Private upload" value={sourceId ?? ""} onChange={(event) => void pick(event.target.value)}>
                    <option value="" disabled>Choose a video</option>
                    {uploads.map((row) => <option key={row.targetId} value={row.targetId}>{row.title} · {row.uploadedAt.slice(0, 10)}</option>)}
                  </select>
                </label>
              ) : null}
            </fieldset>
          ) : null}
          <fieldset className="min-w-0 space-y-1" disabled={busy}>
            <legend className="sb-label">YouTube release</legend>
            {CHOICES.map((choice) => (
              <label key={choice.visibility} className="flex min-h-11 items-start gap-3 py-1.5 text-sm">
                <input type="radio" className="mt-1" name={name} checked={release.visibility === choice.visibility}
                  onChange={() => choose(choice.visibility)} />
                <span className="min-w-0">
                  <span className="block font-medium">{choice.label}</span>
                  <span className="block text-xs text-[var(--text-muted)]">{choice.detail}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {release.visibility === "schedule" ? (
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="block min-w-0">
                <span className="sb-label">Release date and time</span>
                <input type="datetime-local" className="sb-input mt-1 min-w-0" value={release.local}
                  onChange={(event) => onChange({ youtubeRelease: { ...release, local: event.target.value.slice(0, 16) } })} />
              </label>
              <label className="block min-w-0">
                <span className="sb-label">Time zone</span>
                <select className="sb-select mt-1" value={release.timeZone}
                  onChange={(event) => onChange({ youtubeRelease: { ...release, timeZone: event.target.value } })}>
                  {ZONES.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
            </div>
          ) : null}
          {release.visibility === "schedule" && otherDestinations.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-[var(--border-strong)] p-3" data-testid="youtube-separate">
              <p className="text-sm text-[var(--warning)]">
                {otherDestinations.join(", ")} would go out immediately. Schedule YouTube on its own.
              </p>
              <button type="button" className="sb-btn-secondary min-h-11 w-full" onClick={onYouTubeOnly}>
                Use YouTube only
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {reconnect ? (
        <p className="text-sm text-[var(--warning)]">
          {connectHref ? (
            <a className="inline-flex min-h-11 items-center underline" href={connectHref}>Reconnect YouTube</a>
          ) : "YouTube connection setup is unavailable."}
          {" "}BandDuder needs permission to verify the channel and read the video after each change.
        </p>
      ) : null}
      <dl className="grid min-w-0 gap-2 rounded-lg border border-[var(--border)] p-3 text-sm [overflow-wrap:anywhere]" data-testid="youtube-release-summary">
        <Row label="Channel" value={target.accountLabel ?? "No connected channel"} />
        <Row label="Video" value={target.youtubeChoosingUpload ? "Choose and verify a private upload" : sourceId ? `Existing upload: ${receipt?.title || target.title || "Untitled"}`
          : post.media?.kind === "video" ? `New upload: ${post.media.filename}` : "No video attached"} />
        <Row label="Audience" value={target.youtubeChoosingUpload ? "Pending verification" : youtubeAudienceLabel(madeForKids)} />
        <Row label="Action" value={summary.action} />
        <Row label="Date, time and zone" value={summary.when ??
          (release.visibility === "schedule" ? release.local ? `${release.local.replace("T", " ")} (${release.timeZone})` : "Not set"
            : release.visibility === "public" ? "Right after approval" : "No public release")} />
      </dl>
      {sourceId && editable && currentUpload?.restrictions.length ? (
        <p className="text-sm text-[var(--warning)]">YouTube limits: {currentUpload.restrictions.join(", ")}.</p>
      ) : null}
      {sourceId && editable ? (
        <p className="text-xs text-[var(--text-muted)]">
          Only visibility changes. The title, description, tags, audience, thumbnail and captions on YouTube stay as they are. Nothing is uploaded again.
        </p>
      ) : null}
      {problem ? <p role="alert" className="text-sm text-[var(--warning)]" data-testid="youtube-release-problem">{problem}</p> : null}

      {receipt ? (
        <div className="space-y-1 text-sm" data-testid="youtube-release-receipt">
          <p className="text-[var(--text-primary)] [overflow-wrap:anywhere]">{youtubeResultDetail(target)}</p>
          {receipt.restrictions.length ? <p className="text-[var(--warning)]">YouTube limits: {receipt.restrictions.join(", ")}.</p> : null}
          {watchUrl ? (
            <div>
              <p className="text-[var(--text-secondary)]">
                {receipt.watchPage === "reachable" ? "Preview available. Open the video to check playback." : "Watch page unverified. Check playback on YouTube."}
              </p>
              <a className="inline-flex min-h-11 items-center font-semibold text-[var(--accent)] underline" href={watchUrl}
                target="_blank" rel="noopener noreferrer">Watch on YouTube</a>
            </div>
          ) : null}
        </div>
      ) : null}
      {canCheck && !reconnect ? (
        <div>
          <button type="button" className="sb-btn-secondary w-full sm:w-auto" disabled={busy} onClick={() => void check()} data-testid="youtube-check">
            {busy ? "Checking YouTube..." : "Check YouTube"}
          </button>
          <p className="mt-1 text-xs text-[var(--text-muted)]">Reads the current state. It never uploads or publishes.</p>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p> : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="sb-label">{label}</dt>
      <dd className="text-[var(--text-primary)]">{value}</dd>
    </div>
  );
}
