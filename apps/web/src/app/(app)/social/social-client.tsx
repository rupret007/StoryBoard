"use client";

import { EmptyState, SurfaceCard } from "@storyboard/ui";
import {
  canApproveSocialPost,
  defaultActiveSocialPost,
  mergeSocialPost,
  noteFromRecordedShow,
  socialApproveAndPostBlockReason,
  socialApproveBlockReason,
  socialComposerSeeds,
  socialPublishingStatus,
  socialApprovalNotice,
  socialReceiptLabel,
  hasYouTubeManageScope,
  SOCIAL_APPROVAL_UNCERTAIN,
  type YouTubeReceipt,
  type YouTubeRelease,
  type MetricoolHandoffResult,
  type SocialComposerSeed,
  type SocialWeeklyPlanList,
  type SocialVoiceKey
} from "@storyboard/shared";
import { Link2, Megaphone, ShieldCheck, Upload } from "lucide-react";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { publicApiBaseUrl, scopedApiFetch } from "@/lib/api";
import { ProvenanceBadge } from "@/components/provenance-badge";
import { socialSendProvenance } from "@/lib/provenance";
import { descriptionBytes, youtubeDecisionLine, YouTubeReleasePanel, youtubeReleaseProblem, youtubeResultDetail } from "./youtube-release-panel";

export type SocialCaptionVariant = {
  caption: string;
  title?: string;
  tags: string[];
};

export type SocialTarget = {
  id: string;
  platform: "facebook" | "instagram" | "youtube" | "tiktok";
  enabled: boolean;
  caption: string;
  title: string | null;
  tags: string[];
  captionVariants?: SocialCaptionVariant[];
  selectedVariantIndex?: number;
  accountLabel?: string | null;
  accountAdapterMode?: "real" | "mock";
  accountExternalId?: string | null;
  includeFacebookEvent: boolean;
  facebookEventName: string | null;
  status: string;
  externalPostId: string | null;
  externalPostUrl: string | null;
  isDraftOnly: boolean;
  lastError: string | null;
  youtubeRelease?: YouTubeRelease | null;
  /** Last state YouTube reported. Null until a readback is recorded. */
  youtube?: (Pick<YouTubeReceipt, "state" | "checkedAt" | "processing" | "madeForKids" | "title" | "restrictions" | "watchPage" | "approvalMismatch"> &
    { publishAt: string | null; publishedAt: string | null }) | null;
  /** Review details for a reused upload. Held in this form until approval. */
  youtubeChoosingUpload?: boolean;
  youtubeMetadataHash?: string | undefined;
  youtubeAudience?: boolean | null | undefined;
};

export type SocialPost = {
  id: string;
  note: string;
  voiceKey: string;
  status: string;
  approvalRequestId: string | null;
  reviewFingerprint: string;
  createdAt: string;
  captionSource?: "llm" | "template";
  captionNotice?: string | null;
  media: { publicUrl: string; kind: string; filename: string } | null;
  targets: SocialTarget[];
  sendLogs: Array<{
    id: string;
    platform: string;
    outcome: string;
    externalPostId: string | null;
    errorMessage: string | null;
    attemptedAt: string;
    adapterMode: string;
  }>;
  approval?: {
    id: string;
    revision: number;
    status: string;
    approvedAt: string | null;
    approvedBy: string | null;
    actionType: string;
  } | null;
};

export type SocialWorkspace = {
  artist: { id: string; name: string };
  voiceLabel: string;
  voice?: {
    voiceKey: SocialVoiceKey;
    source: "saved" | "seed";
    toneDescription: string;
    toneRules: string[];
    bannedPhrases: string[];
    bannedTopics: string[];
    emojiTolerance: number;
    confirmedFacts: string[];
  };
  adapterMode: "mock" | "real";
  bandAdapterMode?: "mock" | "real";
  demoLocked?: boolean;
  metricool?: { blogId: string; verifiedAt: string; verifiedBy: string } | null;
  connect: { meta: boolean; youtube_publish: boolean; tiktok: boolean };
  accounts: Array<{
    platform: string;
    accountLabel: string;
    externalAccountId: string;
    voiceKey: string;
    status: string;
    handle: string | null;
  }>;
  connections: Array<{
    provider: string;
    status: string;
    accountLabel: string | null;
    scopes?: string[];
    healthStatus?: string | null;
    healthCheckedAt?: string | null;
  }>;
  events: Array<{ id: string; title: string; startsAt: string | null; locationName: string | null }>;
  posts: SocialPost[];
  captionDrafting?: { llmReady: boolean; notice: string };
};

const PLATFORM_LABEL: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok"
};

/** Provider-read YouTube states carry a storage-style prefix. Show words instead. */
function postStatusText(status: string) {
  return status.startsWith("youtube_") ? status.replace("youtube_", "YouTube ").replaceAll("_", " ") : status;
}

export function SocialClient({
  artistId,
  canManage,
  isOwner,
  initial: workspace,
  setWorkspace,
  onReviewState,
  showAccounts = true
}: {
  artistId: string | null;
  canManage: boolean;
  isOwner: boolean;
  initial: SocialWorkspace | null;
  setWorkspace: Dispatch<SetStateAction<SocialWorkspace | null>>;
  onReviewState: (value: "dirty" | "busy" | "clean") => void;
  showAccounts?: boolean;
}) {
  const apiFetch = scopedApiFetch(artistId);
  const [note, setNote] = useState("");
  const [mediaUrl, setMediaUrl] = useState("");
  const [mediaKind, setMediaKind] = useState<"photo" | "video">("photo");
  const [mediaAssetId, setMediaAssetId] = useState<string | null>(null);
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [localFileName, setLocalFileName] = useState("");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => { setHydrated(true); }, []);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [eventId, setEventId] = useState("");
  const [busy, setBusy] = useState<"drop" | "post" | "save" | "refresh" | "upload" | null>(null);
  const [error, setError] = useState("");
  const postingRef = useRef(false);
  const savingRef = useRef(false);
  const [uncertainPostId, setUncertainPostId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [activePost, setActivePost] = useState<SocialPost | null>(defaultActiveSocialPost());
  const [drafts, setDrafts] = useState<SocialTarget[]>([]);
  const approvalAllowed = activePost !== null && canApproveSocialPost({
    isOwner,
    approvalStatus: activePost.approval?.status,
    postStatus: activePost.status,
    hasEnabledTarget: drafts.some((target) => target.enabled)
  });
  const canEditDraft = canManage && activePost?.approval?.status === "pending" &&
    ["draft", "pending_approval"].includes(activePost.status) && busy === null &&
    uncertainPostId !== activePost.id;

  const selectedEvent = workspace?.events.find((row) => row.id === eventId) ?? null;
  const publishingStatus = socialPublishingStatus(workspace?.adapterMode === "real" ? "real" : "mock");
  const [planSeeds, setPlanSeeds] = useState<SocialComposerSeed[]>([]);
  const knownEventKey = (workspace?.events ?? []).map((row) => row.id).join(",");

  // This week's plan feeds the composer. Picking an item only fills the note.
  useEffect(() => {
    if (!artistId || !canManage) return;
    let active = true;
    scopedApiFetch(artistId)<SocialWeeklyPlanList>("/manager/social-weekly-plans")
      .then((list) => { if (active && list.artistId === artistId) setPlanSeeds(socialComposerSeeds(list, knownEventKey ? knownEventKey.split(",") : [])); })
      .catch(() => { if (active) setPlanSeeds([]); });
    return () => { active = false; };
  }, [artistId, canManage, knownEventKey]);

  function applySeed(seed: SocialComposerSeed) {
    setNote(seed.note);
    setEventId(seed.eventId ?? "");
  }
  const approveBlock = socialApproveBlockReason(activePost, drafts);
  const youtube = drafts.find((target) => target.platform === "youtube");
  const scheduling = youtube?.enabled && youtube.youtubeRelease?.visibility === "schedule";
  const connection = workspace?.connections.find((row) => row.provider === "youtube_publish");
  const review = {
    live: workspace?.adapterMode === "real" && youtube?.accountAdapterMode === "real",
    canManageVideos: connection?.status === "active" && hasYouTubeManageScope(connection.scopes),
    otherDestinations: drafts.filter((row) => row.enabled && row.platform !== "youtube").map((row) => PLATFORM_LABEL[row.platform] ?? row.platform)
  };
  // Metricool only supports a fresh private upload. Never stage an existing or attempted YouTube release again.
  const hideMetricool = youtube?.enabled && (youtube.youtubeRelease?.sourceTargetId ||
    (youtube.youtubeRelease && youtube.youtubeRelease.visibility !== "private") ||
    activePost?.sendLogs.some((row) => row.platform === "youtube" && row.adapterMode === "real"));
  const youtubeProblem = activePost && approvalAllowed && youtube
    ? youtubeReleaseProblem(youtube, activePost.media, review) : null;
  const youtubeDecision = approvalAllowed ? youtubeDecisionLine(youtube) : null;
  const approveEnabled = isOwner && busy === null && activePost !== null &&
    uncertainPostId !== activePost.id && approveBlock === null && approvalAllowed && youtubeProblem === null;
  const approveBlockReason = socialApproveAndPostBlockReason({
    postStatus: activePost?.status,
    approvalStatus: activePost?.approval?.status
  }) ?? (activePost && uncertainPostId === activePost.id ? SOCIAL_APPROVAL_UNCERTAIN : null);

  function keepPost(post: SocialPost) {
    setActivePost(post);
    setDrafts(post.targets);
    setWorkspace((current) => (current ? { ...current, ...mergeSocialPost(current, post) } : current));
  }

  function resetComposerForNewDrop() {
    setNote("");
    setMediaUrl("");
    setMediaKind("photo");
    setMediaAssetId(null);
    setLocalPreview(null);
    setLocalFileName("");
    setUploadProgress(null);
    setEventId("");
  }

  async function reloadWorkspaceFromServer(preferredPostId?: string) {
    if (!artistId) return;
    const next = await apiFetch<SocialWorkspace>("/social");
    setWorkspace(next);
    const selectedId = preferredPostId ?? activePost?.id;
    if (!selectedId) return;
    const match = next.posts.find((row) => row.id === selectedId);
    if (match) {
      setActivePost(match);
      setDrafts(match.targets);
      setUncertainPostId(null);
    }
  }

  async function uploadFile(file: File) {
    if (!canManage) return;
    setBusy("upload");
    setError("");
    setNotice("");
    setMediaAssetId(null);
    if (localPreview) URL.revokeObjectURL(localPreview);
    const preview = URL.createObjectURL(file);
    setLocalPreview(preview);
    setLocalFileName(file.name);
    setMediaKind(file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(file.name) ? "video" : "photo");
    setUploadProgress(0);
    try {
      const init = await apiFetch<{
        id: string;
        chunkSize: number;
        byteSize: number;
      }>("/social/media", {
        method: "POST",
        json: {
          filename: file.name,
          mimeType: file.type || (file.name.endsWith(".mov") ? "video/quicktime" : "application/octet-stream"),
          byteSize: file.size
        }
      });
      let offset = 0;
      while (offset < file.size) {
        const end = Math.min(offset + init.chunkSize, file.size);
        const buf = await file.slice(offset, end).arrayBuffer();
        const next = await apiFetch<{ receivedBytes: number }>("/social/media/" + init.id + "/chunks", {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Range": `bytes ${offset}-${end - 1}/${file.size}`
          },
          body: buf
        });
        offset = next.receivedBytes;
        setUploadProgress(Math.round((offset / file.size) * 100));
      }
      const done = await apiFetch<{ id: string; ready: boolean }>("/social/media/" + init.id + "/complete", {
        method: "POST"
      });
      setMediaAssetId(done.id);
      setUploadProgress(100);
      setNotice("File is stored on the server. Add a note, then draft captions. Nothing has posted.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The file could not be stored.");
      setMediaAssetId(null);
      setUploadProgress(null);
    } finally {
      setBusy(null);
    }
  }

  function canReplaceReview() {
    return !changedDraft || !canEditDraft || window.confirm("Discard unsaved changes to captions, destinations, visibility or release time?");
  }

  async function drop() {
    if (!canManage || !canReplaceReview()) return;
    setBusy("drop");
    setError("");
    setNotice("");
    try {
      const created = await apiFetch<SocialPost>("/social/drops", {
        method: "POST",
        json: {
          note,
          mediaAssetId: mediaAssetId || undefined,
          mediaUrl: mediaAssetId ? undefined : mediaUrl.trim() || undefined,
          mediaKind,
          eventId: eventId || undefined
        }
      });
      keepPost(created);
      setNotice(
        created.captionNotice
          ? `${created.captionNotice} Review each platform, then approve once. Nothing has posted.`
          : "Drafts ready. Review each platform, then approve once. Nothing has posted."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The drop could not be drafted.");
    } finally {
      setBusy(null);
    }
  }

  const changedDraft = !!activePost && JSON.stringify(drafts) !== JSON.stringify(activePost.targets);
  useEffect(() => {
    onReviewState(busy ? "busy" : changedDraft && canEditDraft ? "dirty" : "clean");
    return () => onReviewState("clean");
  }, [busy, changedDraft, canEditDraft, onReviewState]);

  function draftEdits() {
    return drafts.map((row) => ({
      id: row.id,
      enabled: row.enabled,
      caption: row.caption,
      title: row.enabled ? row.title ?? undefined : undefined,
      tags: !row.enabled || row.youtubeRelease?.sourceTargetId ? [] : row.tags,
      ...(row.enabled && row.platform === "youtube" && row.youtubeRelease ? {
        youtubeRelease: row.youtubeRelease, youtubeMetadataHash: row.youtubeMetadataHash
      } : {}),
      includeFacebookEvent: row.includeFacebookEvent,
      selectedVariantIndex: row.selectedVariantIndex ?? 0
    }));
  }

  async function saveDraft() {
    if (!activePost?.approval || !isOwner || !canEditDraft || savingRef.current || postingRef.current) return;
    if (youtube?.enabled && (youtube.youtubeChoosingUpload || youtube.youtubeRelease)) {
      const issue = youtubeReleaseProblem(youtube, activePost.media, review);
      if (issue) { setError(issue); return; }
    }
    savingRef.current = true;
    setBusy("save");
    setError("");
    setNotice("");
    try {
      const saved = await apiFetch<SocialPost>("/social/save-draft", {
        method: "POST",
        json: {
          postId: activePost.id,
          expectedRevision: activePost.approval.revision,
          reviewFingerprint: activePost.reviewFingerprint,
          targets: draftEdits()
        }
      });
      keepPost(saved);
      setNotice("Draft saved. An owner must approve it before posting.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save not confirmed. Refresh status to check this draft.");
    } finally {
      savingRef.current = false;
      setBusy(null);
    }
  }

  async function approveAndPost() {
    if (!approvalAllowed || !activePost || savingRef.current || postingRef.current || uncertainPostId === activePost.id) return;
    if (!approveEnabled) return;
    // The owner may have left the form open past the chosen time.
    const issue = youtube && youtubeReleaseProblem(youtube, activePost.media, review);
    if (issue) { setError(issue); return; }
    postingRef.current = true;
    setBusy("post");
    setError("");
    setNotice("");
    try {
      const posted = await apiFetch<SocialPost>("/social/approve-and-post", {
        method: "POST",
        json: {
          postId: activePost.id,
          reviewFingerprint: activePost.reviewFingerprint,
          targets: draftEdits()
        }
      });
      keepPost(posted);
      resetComposerForNewDrop();
      setNotice(socialApprovalNotice(posted.targets));
    } catch (failure) {
      setUncertainPostId(activePost.id);
      // Keep the cautious guidance, but say why when the server gave a reason such as a passed time.
      const status = (failure as { status?: number } | null)?.status;
      const reason = failure instanceof Error && (status === 400 || status === 409) ? failure.message + " " : "";
      setError(reason + SOCIAL_APPROVAL_UNCERTAIN);
    } finally {
      postingRef.current = false;
      setBusy(null);
    }
  }

  async function refreshStatus() {
    if (!canReplaceReview()) return;
    setBusy("refresh");
    setNotice("");
    try {
      await reloadWorkspaceFromServer();
      setError("");
    } catch {
      setError("Status could not be refreshed. The send outcome is still unconfirmed.");
    } finally {
      setBusy(null);
    }
  }

  function connectHref(provider: "meta" | "youtube_publish" | "tiktok") {
    if (!artistId) return "#";
    return `${publicApiBaseUrl()}/social/connect/${provider}/start?artistId=${encodeURIComponent(artistId)}`;
  }

  if (!workspace || !artistId) {
    return (
      <EmptyState
        title="Social is unavailable"
        description="Your band could not be verified. Reload before drafting or approving a post."
      />
    );
  }

  return (
    <div className="space-y-6">
      <SurfaceCard>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="sb-kicker">Voice</p>
            <h2 className="mt-2 text-xl font-semibold text-[var(--text-primary)]">{workspace.artist.name}</h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{workspace.voiceLabel}</p>
          </div>
          <p className="text-sm text-[var(--text-secondary)]" data-testid="social-publishing-status">
            {publishingStatus.label}
          </p>
        </div>
        <p className="mt-4 text-sm text-[var(--text-secondary)]">
          Drafts use a neutral voice by default and use this workspace’s saved voice profile when available. An account check runs before every send.
          Manager chat still will not publish.
        </p>
        <p
          data-testid="social-caption-source"
          className="mt-3 text-sm text-[var(--text-secondary)]"
        >
          {workspace.captionDrafting?.notice ??
            "Template captions - no LLM key is set. These are the fallback drafts."}
        </p>
      </SurfaceCard>

      <SurfaceCard data-testid="social-composer">
        <div className="flex items-center gap-2">
          <Megaphone className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="text-base font-semibold">Drop media and a note</h3>
        </div>
        <div className="mt-4 grid gap-4">
          <div>
            <span className="text-sm text-[var(--text-secondary)]">Photo or video</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*,video/mp4,video/quicktime,video/webm"
              className="sr-only"
              aria-hidden="true"
              tabIndex={-1}
              data-testid="social-file-input"
              disabled={!hydrated || !canManage || busy !== null}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void uploadFile(file);
                event.target.value = "";
              }}
            />
            <button
              type="button"
              data-testid="social-file-dropzone"
              className={`mt-1 flex min-h-32 w-full flex-col items-center justify-center rounded-xl border border-dashed px-4 py-6 text-center ${
                dragging
                  ? "border-[var(--accent)] bg-cyan-500/10"
                  : "border-[var(--border)] bg-[var(--surface-0)]"
              }`}
              disabled={!hydrated || !canManage || busy !== null}
              onClick={() => fileInputRef.current?.click()}
              onDragEnter={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const file = event.dataTransfer.files?.[0];
                if (file) void uploadFile(file);
              }}
            >
              <Upload className="h-5 w-5 text-[var(--accent)]" />
              <p className="mt-2 text-sm font-medium">Drop a photo or video, or tap to choose one</p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Works from a phone camera roll. Videos up to 2 GB upload in chunks with progress.
              </p>
            </button>
            {uploadProgress !== null ? (
              <div className="mt-3" data-testid="social-upload-progress">
                <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <div
                    className="h-full bg-[var(--accent)]"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  {uploadProgress < 100 ? `Uploading ${uploadProgress}%` : `Stored ${localFileName}`}
                </p>
              </div>
            ) : null}
            {localPreview && mediaKind === "photo" ? (
              <img src={localPreview} alt="" className="mt-3 max-h-48 rounded-lg border border-[var(--border)] object-contain" />
            ) : null}
            {localPreview && mediaKind === "video" ? (
              <video src={localPreview} controls className="mt-3 max-h-48 w-full rounded-lg border border-[var(--border)]" />
            ) : null}
            <label className="mt-4 block text-sm">
              <span className="text-[var(--text-secondary)]">Optional public https URL</span>
              <input
                className="sb-input mt-1"
                value={mediaUrl}
                onChange={(event) => setMediaUrl(event.target.value)}
                placeholder="Only if the file already lives on the web"
                disabled={!canManage || Boolean(mediaAssetId)}
              />
            </label>
          </div>
          {planSeeds.length > 0 ? (
            <div data-testid="social-plan-seeds">
              <p className="text-sm text-[var(--text-secondary)]">From this week&apos;s plan</p>
              <ul className="mt-1 space-y-2">
                {planSeeds.map((seed) => (
                  <li key={seed.itemId}>
                    <button
                      type="button"
                      className="sb-btn-secondary min-h-11 w-full justify-start px-3 text-left text-sm"
                      disabled={!canManage || busy !== null}
                      onClick={() => applySeed(seed)}
                    >
                      {seed.dueOn ? `${seed.dueOn} · ` : ""}{seed.title}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-[var(--text-muted)]">Picking an item fills the note. Nothing is drafted or posted until you choose to.</p>
            </div>
          ) : null}
          <label className="block text-sm">
            <span className="text-[var(--text-secondary)]">Note</span>
            <textarea
              className="sb-input mt-1 min-h-28"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Live at Example Hall on Friday"
              disabled={!canManage}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="text-[var(--text-secondary)]">Media kind</span>
              <select
                className="sb-select mt-1"
                value={mediaKind}
                onChange={(event) => setMediaKind(event.target.value as "photo" | "video")}
                disabled={!canManage || Boolean(mediaAssetId)}
              >
                <option value="photo">Photo / feed</option>
                <option value="video">Video / Reel</option>
              </select>
            </label>
            <label className="block text-sm">
              <span className="text-[var(--text-secondary)]">Show for caption facts</span>
              <select
                className="sb-select mt-1"
                value={eventId}
                onChange={(event) => {
                  const nextId = event.target.value;
                  const previousEvent = workspace.events.find((row) => row.id === eventId) ?? null;
                  setEventId(nextId);
                  const recorded = workspace.events.find((row) => row.id === nextId) ?? null;
                  setNote((current) => noteFromRecordedShow(current, recorded, previousEvent));
                }}
                disabled={!canManage}
              >
                <option value="">No linked show</option>
                {workspace.events.map((event) => (
                  <option key={event.id} value={event.id}>
                    {event.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {selectedEvent ? (
            <p className="text-xs text-[var(--text-muted)]" data-testid="social-recorded-show">
              Using recorded show: {selectedEvent.title}
              {selectedEvent.locationName ? ` · ${selectedEvent.locationName}` : ""}. Captions will
              not add a city, date, or ticket URL that is not on this event.
            </p>
          ) : null}
          <button
            type="button"
            className="sb-btn-primary min-h-11 px-4 text-sm font-medium"
            onClick={() => void drop()}
            disabled={!canManage || !note.trim() || busy !== null || (uploadProgress !== null && uploadProgress < 100)}
          >
            {busy === "drop" ? "Drafting…" : "Draft captions"}
          </button>
        </div>
      </SurfaceCard>

      {activePost ? (
        <SurfaceCard elevated>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="sb-kicker">Approve once</p>
              <h3 className="mt-2 text-lg font-semibold">Per-platform preview</h3>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                Approval {activePost.approval?.status ?? "pending"}
                {activePost.approvalRequestId ? ` · ${activePost.approvalRequestId}` : ""}
                {" · "}
                {postStatusText(activePost.status)}
              </p>
              {activePost.captionNotice ? (
                <p className="mt-2 text-xs text-[var(--text-muted)]" data-testid="social-caption-notice">
                  {activePost.captionNotice}
                </p>
              ) : null}
              {approveBlockReason ? (
                <p className="mt-2 text-xs text-[var(--text-muted)]" data-testid="social-approve-blocked">
                  {approveBlockReason}
                </p>
              ) : null}
              {approveBlock === "already_posted" ? (
                <p className="mt-2 text-xs text-[var(--text-muted)]" data-testid="social-already-posted">
                  This drop already has an approval record. Draft a new drop to post again. Nothing extra
                  will send from here.
                </p>
              ) : null}
            </div>
          </div>
          {!isOwner ? <p className="mt-3 text-sm text-[var(--text-muted)]">Only an owner can approve and post.</p> : null}
          <button type="button" className="sb-btn-secondary mt-3 min-h-11 px-3 text-sm" disabled={busy !== null} onClick={() => void refreshStatus()}>
            Refresh status
          </button>
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{publishingStatus.detail}</p>
          {activePost.media ? (
            <div className="mt-4">
              <p className="text-sm text-[var(--text-secondary)]">Media for this approval: {activePost.media.filename}</p>
              {activePost.media.kind === "video" ? (
                <video controls className="mt-2 max-h-64 w-full rounded-lg" src={activePost.media.publicUrl.startsWith("/") ? `${publicApiBaseUrl()}${activePost.media.publicUrl}` : activePost.media.publicUrl} />
              ) : (
                <img alt="Media for the selected post" referrerPolicy="no-referrer" className="mt-2 max-h-64 rounded-lg object-contain" src={activePost.media.publicUrl.startsWith("/") ? `${publicApiBaseUrl()}${activePost.media.publicUrl}` : activePost.media.publicUrl} />
              )}
            </div>
          ) : <p className="mt-3 text-sm text-[var(--text-muted)]">No media attached to this approval.</p>}
          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            {drafts.map((target, index) => (
              <article key={target.id} className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-4 [overflow-wrap:anywhere]">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-semibold">{PLATFORM_LABEL[target.platform]}</h4>
                  <label className="flex min-h-11 min-w-11 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      aria-label={`Include ${PLATFORM_LABEL[target.platform]}`}
                      checked={target.enabled}
                      onChange={(event) => {
                        const next = [...drafts];
                        next[index] = { ...target, enabled: event.target.checked };
                        setDrafts(next);
                      }}
                      disabled={!canEditDraft || (scheduling && target.platform !== "youtube" && !target.enabled)}
                    />
                    {target.enabled ? "On" : "Off"}
                  </label>
                </div>
                <p className="mt-2 text-xs text-[var(--text-secondary)]">
                  Destination: {target.accountLabel ?? "No connected account"}
                  {target.accountExternalId ? ` · ${target.accountExternalId}` : ""}
                </p>
                {(target.captionVariants?.length ?? 0) > 1 && !target.youtubeRelease?.sourceTargetId && !target.youtubeChoosingUpload ? (
                  <div className="mt-3 flex flex-wrap gap-2" data-testid={`social-caption-variants-${target.platform}`}>
                    {target.captionVariants!.map((variant, variantIndex) => (
                      <button
                        key={`${target.id}-variant-${variantIndex}`}
                        type="button"
                        data-testid={`social-caption-variant-${target.platform}-${variantIndex}`}
                        className={`min-h-11 rounded-lg px-3 text-sm ${
                          (target.selectedVariantIndex ?? 0) === variantIndex
                            ? "bg-[var(--accent)] font-semibold text-slate-950"
                            : "border border-[var(--border)] text-[var(--text-secondary)]"
                        }`}
                        disabled={!canEditDraft}
                        onClick={() => {
                          const next = [...drafts];
                          next[index] = {
                            ...target,
                            caption: variant.caption,
                            title: variant.title ?? target.title,
                            tags: variant.tags,
                            selectedVariantIndex: variantIndex
                          };
                          setDrafts(next);
                        }}
                      >
                        Option {variantIndex + 1}
                      </button>
                    ))}
                  </div>
                ) : null}
                {target.platform === "youtube" ? (
                  <input
                    className="sb-input mt-3"
                    value={target.title ?? ""}
                    onChange={(event) => {
                      const next = [...drafts];
                      next[index] = { ...target, title: event.target.value };
                      setDrafts(next);
                    }}
                    disabled={!canEditDraft || target.youtubeChoosingUpload || Boolean(target.youtubeRelease?.sourceTargetId)}
                    aria-label="YouTube title"
                  />
                ) : null}
                <textarea
                  className="sb-input mt-3 min-h-32"
                  value={target.caption}
                  onChange={(event) => {
                    const next = [...drafts];
                    next[index] = { ...target, caption: event.target.value };
                    setDrafts(next);
                  }}
                  disabled={!canEditDraft || target.youtubeChoosingUpload || Boolean(target.youtubeRelease?.sourceTargetId)}
                  aria-label={`${PLATFORM_LABEL[target.platform]} caption`}
                />
                {target.platform === "youtube" ? (
                  <>
                    {canEditDraft && target.enabled && !target.youtubeChoosingUpload && !target.youtubeRelease?.sourceTargetId ? (
                      <p className="mt-1 text-xs text-[var(--text-muted)]" data-testid="youtube-lengths">
                        Title {target.title?.length ?? 0}/100 · Description {descriptionBytes(target.caption)}/5,000 bytes
                      </p>
                    ) : null}
                    {target.tags.length > 0 && (
                      <p className="mt-3 text-xs text-[var(--text-muted)] [overflow-wrap:anywhere]">Tags: {target.tags.join(", ")}</p>
                    )}
                    <YouTubeReleasePanel
                      key={target.id}
                      api={apiFetch}
                      post={activePost}
                      target={target}
                      original={activePost.targets.find((row) => row.id === target.id)}
                      editable={canEditDraft && isOwner && target.enabled}
                      {...review}
                      onYouTubeOnly={() => setDrafts((current) => current.map((row) =>
                        row.platform === "youtube" ? row : { ...row, enabled: false }))}
                      connectHref={workspace.connect.youtube_publish ? connectHref("youtube_publish") : null}
                      canCheck={isOwner && review.live && Boolean(target.youtube || target.externalPostId ||
                        ["unknown", "sending", "private_upload", "youtube_unlisted", "youtube_scheduled", "youtube_release_due"].includes(target.status)) &&
                        activePost.sendLogs.some((log) => log.platform === "youtube" && log.adapterMode === "real")}
                      // Uses the latest drafts because the video lookup finishes after other edits.
                      onChange={(patch) => setDrafts((current) => current.map((row) => row.id === target.id ? { ...row, ...patch } : row))}
                      onChecked={(checked) => { keepPost(checked); setUncertainPostId(null); setError(""); }}
                    />
                  </>
                ) : null}
                {target.platform === "tiktok" ? (
                  <p className="mt-3 text-xs text-[var(--text-muted)]">
                    TikTok sends an inbox draft. Finish it in the TikTok app.
                  </p>
                ) : null}
                <p className="mt-3 text-xs text-[var(--text-secondary)]" data-testid={`social-receipt-${target.platform}`}>
                  {socialReceiptLabel(target.youtube?.approvalMismatch ? { status: "unknown", externalPostId: null } : target)}
                  {target.externalPostId && !target.youtube?.approvalMismatch ? ` · Reference ID: ${target.externalPostId}` : ""}
                </p>
                {target.lastError ? (
                  <p className="mt-3 text-xs text-rose-200">{target.lastError}</p>
                ) : null}
              </article>
            ))}
          </div>
          {changedDraft && isOwner ? (
            <p className="mt-3 text-sm text-[var(--text-secondary)]">Unsaved changes. Save this draft before leaving.</p>
          ) : null}
          <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-10 mt-4 w-full rounded-xl bg-[var(--surface-1)] py-1 sm:static">
            {youtubeDecision ? (
              <p className="mb-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 text-sm text-[var(--text-primary)] [overflow-wrap:anywhere] sm:mb-0"
                data-testid="youtube-decision">{!review.live ? "Simulation · " : ""}{youtubeDecision}</p>
            ) : null}
            <div className="flex items-stretch justify-end gap-2">
              {isOwner && activePost.approval?.status === "pending" ? (
                <button type="button" className="sb-btn-secondary min-h-11 shrink-0 px-3 text-sm"
                  disabled={!canEditDraft || !changedDraft || !drafts.some(row => row.enabled) ||
                    Boolean(youtube?.enabled && (youtube.youtubeChoosingUpload || youtube.youtubeRelease) && youtubeProblem)}
                  onClick={() => void saveDraft()}>
                  {busy === "save" ? "Saving…" : "Save draft"}
                </button>
              ) : null}
              <button
                type="button"
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-sm font-semibold text-slate-950 disabled:bg-[var(--surface-0)] disabled:text-[var(--text-secondary)] sm:w-auto"
                onClick={() => void approveAndPost()}
                disabled={!approveEnabled}
                data-testid="social-approve-and-post"
              >
                <ShieldCheck className="h-4 w-4" />
                {busy === "post" ? "Posting…" : activePost.status === "posted" ? "Already posted" : activePost.status === "simulated" ? "Simulation complete" : approveBlockReason ? "Approval unavailable"
                  : scheduling ? review.live ? "Approve & schedule YouTube" : "Simulate YouTube schedule" : "Approve & post"}
              </button>
              <button
                type="button"
                className="hidden"
                tabIndex={-1}
                aria-hidden
                disabled={!approvalAllowed || busy !== null || uncertainPostId === activePost.id}
              />
            </div>
          </div>
          {isOwner && artistId && !hideMetricool && ["approved", "executed"].includes(activePost.approval?.status ?? "") ? (
            <MetricoolCopy
              key={JSON.stringify([artistId, activePost.id, activePost.approvalRequestId, activePost.reviewFingerprint])}
              artistId={artistId}
              postId={activePost.id}
            />
          ) : null}
        </SurfaceCard>
      ) : (
        <EmptyState
          title="No drop in review"
          description="Write a note, drop a photo or video (or paste a public https URL), then draft captions."
        />
      )}

      {notice ? (
        <p role="status" className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-3 text-sm text-cyan-100">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-100">
          {error}
        </p>
      ) : null}

      <SurfaceCard>
        <h3 className="text-base font-semibold">Drafts and recent sends</h3>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">Check the latest available results by platform. Simulations do not publish. A platform ID alone does not confirm a public post.</p>
        {workspace.posts.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--text-secondary)]">No drafts or sends yet.</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {workspace.posts.map((post) => (
              <li key={post.id} className="rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3">
                <button
                  type="button"
                  className="min-h-11 min-w-11 text-left text-sm font-medium"
                  disabled={busy !== null}
                  onClick={() => {
                    if (!canReplaceReview()) return;
                    setNotice("");
                    setError("");
                    setActivePost(post);
                    setDrafts(post.targets);
                  }}
                >
                  {post.note}
                </button>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {postStatusText(post.status)} · {post.targets.filter((row) => row.externalPostId).length} platform IDs
                </p>
                {post.targets.filter((row) => row.youtube).map((row) => (
                  <p key={row.id} className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]" data-testid="youtube-recent-status">
                    YouTube: {socialReceiptLabel(row.youtube?.approvalMismatch ? { status: "unknown", externalPostId: null } : row)}. {youtubeResultDetail(row)}
                  </p>
                ))}
                {post.sendLogs.length ? (
                  <ul className="mt-2 space-y-1 text-xs text-[var(--text-secondary)]">
                    {post.sendLogs.slice(0, 6).map((log) => (
                      <li key={log.id}>
                        {PLATFORM_LABEL[log.platform] ?? log.platform}: {log.outcome}
                        {log.externalPostId ? ` · ${log.externalPostId}` : ""}
                        {log.errorMessage ? ` · ${log.errorMessage}` : ""}
                        <ProvenanceBadge provenance={socialSendProvenance(log, workspace.demoLocked)} />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </SurfaceCard>

      {showAccounts ? <SurfaceCard data-testid="social-connect-accounts">
        <div className="flex items-center gap-2">
          <Link2 className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="text-base font-semibold">Connect accounts</h3>
        </div>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          Owner-only OAuth. Tokens are stored encrypted server-side or read from env vars. Nothing is committed.
        </p>
        <dl className="mt-4 grid gap-3 sm:grid-cols-3">
          {[
            { provider: "meta" as const, label: "Facebook / Instagram", ready: workspace.connect.meta },
            { provider: "youtube_publish" as const, label: "YouTube", ready: workspace.connect.youtube_publish }
          ].map((row) => (
            <div key={row.provider} className="rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3">
              <dt className="text-sm font-medium">{row.label}</dt>
              <dd className="mt-1 text-xs text-[var(--text-muted)]">
                {row.ready ? "App credentials are configured." : "Credentials are not configured on this server yet."}
              </dd>
              {isOwner && row.ready ? (
                <a className="sb-btn-secondary mt-3 inline-flex min-h-11 items-center px-3 text-sm" href={connectHref(row.provider)}>
                  Connect
                </a>
              ) : null}
              {isOwner && !row.ready ? (
                <div className="mt-3">
                  <span className="inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-semibold text-amber-200">Preview</span>
                  <button type="button" className="sb-btn-secondary mt-2 min-h-11" disabled>
                    Connect
                  </button>
                  <p className="mt-2 text-xs text-[var(--text-muted)]">Credentials are not configured on this server yet.</p>
                </div>
              ) : null}
              {!isOwner ? (
                <p className="mt-3 text-xs text-[var(--text-muted)]">Owner only</p>
              ) : null}
            </div>
          ))}
        </dl>
        {workspace.accounts.length ? (
          <ul className="mt-4 space-y-1 text-sm text-[var(--text-secondary)]">
            {workspace.accounts.map((account) => (
              <li key={`${account.platform}-${account.externalAccountId}`}>
                {PLATFORM_LABEL[account.platform] ?? account.platform}: {account.accountLabel}
              </li>
            ))}
          </ul>
        ) : null}
      </SurfaceCard> : null}
    </div>
  );
}

function CopyCaption({ network, text }: { network: string; text: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(network === "shared" ? "Shared caption copied." : network + " caption copied.");
    } catch {
      setStatus("Select the caption and copy it manually.");
    }
  }

  return (
    <>
      <button type="button" className="sb-btn-secondary mt-2 min-h-11" aria-label={`Copy ${network} caption`}
        onClick={() => void copy()}>Copy caption</button>
      <p role="status" className="text-sm empty:hidden mt-2">{status}</p>
    </>
  );
}

function MetricoolCopy({ artistId, postId }: { artistId: string; postId: string }) {
  const [copy, setCopy] = useState<MetricoolHandoffResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // Combine only identical approved copy. Keep titles and YouTube settings tied
  // to the individual destination even when the caption can be copied once.
  const shared = copy?.compatible && copy.bundles.length > 1 &&
    copy.bundles.every(row => row.text === copy.info.text);
  const groups = !copy ? [] : shared ? [copy.bundles] : copy.bundles.map(row => [row]);

  async function prepare() {
    if (loading) return;
    setCopy(null);
    setError("");
    setLoading(true);
    try {
      const read = scopedApiFetch(artistId);
      setCopy(await read<MetricoolHandoffResult>("/social/posts/" + postId + "/metricool-handoff", { method: "POST", json: {} }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not prepare the copy. Nothing was scheduled.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-3 min-w-0">
      <button
        type="button"
        className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-[var(--border)] px-4 text-sm font-semibold sm:w-auto"
        data-testid="social-metricool-handoff"
        onClick={() => void prepare()}
        disabled={loading}
      >
        {loading ? "Preparing copy..." : "View Metricool copy"}
      </button>
      {error ? <p role="alert" data-testid="social-handoff-error" className="mt-3 text-sm text-[var(--danger)]">{error}</p> : null}
      {copy ? (
        <div data-testid="social-metricool-handoff-text" className="mt-3 space-y-3 text-sm text-[var(--text-secondary)]">
          <p role="status">{copy.notice}</p>
          {groups.map(group => {
            const first = group[0]!;
            const names = group.map(row => row.network).join(", ");
            return (
              <section key={names} className="rounded-lg border border-[var(--border)] p-3 [overflow-wrap:anywhere]">
                <h3 className="font-semibold text-[var(--text-primary)]">{names}</h3>
                <p className="mt-2 whitespace-pre-wrap select-text">{first.text}</p>
                {group.map(row => row.title || row.youtubeData ? (
                  <div key={row.network} className="mt-2 space-y-1">
                    {row.title ? <p className="whitespace-pre-wrap select-text">{shared ? row.network + " title" : "Title"}: {row.title}</p> : null}
                    {row.youtubeData && (
                      <>
                        <p>Keep the upload private in YouTube.</p>
                        {row.youtubeData.tags.length > 0 && (
                          <p className="whitespace-pre-wrap select-text">Tags: {row.youtubeData.tags.join(", ")}</p>
                        )}
                      </>
                    )}
                  </div>
                ) : null)}
                <CopyCaption network={shared ? "shared" : first.network} text={first.text} />
              </section>
            );
          })}
          {copy.compatible && (
            <details>
              <summary className="min-h-11 cursor-pointer content-center font-semibold">Metricool details</summary>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs [overflow-wrap:anywhere]">{JSON.stringify(copy.payload, null, 2)}</pre>
            </details>
          )}
        </div>
      ) : null}
    </div>
  );
}
