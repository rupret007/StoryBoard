"use client";

import { EmptyState, SurfaceCard } from "@storyboard/ui";
import {
  bandDayLabel,
  bandInstantDay,
  bandShortDayLabel,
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
  SOCIAL_APPROVAL_UNCERTAIN,
  type MetricoolHandoffResult,
  type SocialComposerSeed,
  type SocialWeeklyPlanList,
  type SocialVoiceKey
} from "@storyboard/shared";
import { Link2 } from "lucide-react";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { publicApiBaseUrl, scopedApiFetch } from "@/lib/api";
import { ProvenanceBadge } from "@/components/provenance-badge";
import { socialSendProvenance } from "@/lib/provenance";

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
  accountExternalId?: string | null;
  includeFacebookEvent: boolean;
  facebookEventName: string | null;
  status: string;
  externalPostId: string | null;
  externalPostUrl: string | null;
  isDraftOnly: boolean;
  lastError: string | null;
};

export type SocialPost = {
  id: string;
  note: string;
  showId?: string | null;
  showTitle?: string | null;
  voiceKey: string;
  status: string;
  approvalRequestId: string | null;
  metricoolPostId?: string | null;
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
    healthStatus?: string | null;
    healthCheckedAt?: string | null;
  }>;
  events: Array<{ id: string; title: string; startsAt: string | null; locationName: string | null }>;
  recapShows: Array<{ id: string; title: string; startsAt: string; timezone: string | null; locationName: string }>;
  posts: SocialPost[];
  captionDrafting?: { llmReady: boolean; notice: string };
};

const PLATFORM_LABEL: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok"
};

function approvedWithoutAccount(post: SocialPost) {
  const enabled = post.targets.filter(target => target.enabled);
  return enabled.length > 0 && enabled.every(target => target.status === "approved_no_account");
}

function awaitingApproval(post: SocialPost) {
  return isDraft(post) && post.approval?.status === "pending";
}

function isDraft(post: SocialPost) {
  return post.status === "draft" || post.status === "pending_approval";
}

// The campaign editor saves the goal in the post note.
const campaignGoals = new Map([
  ["Show campaign · Tickets", { label: "Tickets", value: "tickets" }],
  ["Show campaign · Attendance", { label: "Attendance", value: "attendance" }],
  ["Show campaign · Shares", { label: "Shares", value: "share" }]
]);

function campaignDraft(post: SocialPost) {
  const [target] = post.targets;
  if (post.status !== "draft" || post.approval || post.approvalRequestId ||
    post.targets.length !== 1 || !target?.isDraftOnly || target.enabled) return null;
  const goal = campaignGoals.get(post.note);
  return {
    target,
    goal: goal?.label ?? post.note,
    href: post.showId && goal
      ? `/social?tab=week&show=${encodeURIComponent(post.showId)}&goal=${goal.value}`
      : "/social?tab=week"
  };
}

function postStatus(post: SocialPost, canManage: boolean) {
  const enabled = post.targets.filter(target => target.enabled);
  if (approvedWithoutAccount(post)) return "Approved for export. Use Download CSV.";
  if (post.status === "scheduled_in_metricool" || post.metricoolPostId) return "Schedule unconfirmed. Check the date in Metricool.";
  if (awaitingApproval(post)) {
    if (!enabled.length) return "Choose a platform to review.";
    return enabled.every(target => !target.accountExternalId && !target.accountLabel)
      ? "Needs owner approval for export"
      : "Needs owner approval";
  }
  switch (post.status) {
    case "draft": return canManage && campaignDraft(post) ? "Saved · Open in “This week”" : "Saved draft";
    case "pending_approval": return "Check the decision in Approvals.";
    case "approved": return "Approved. Check progress in Approvals.";
    case "cancelled": return "Approval closed. Start a new post to try again.";
    case "simulated": return "Simulation complete. No public post.";
    case "private_upload": return "Private video. Publish in YouTube Studio.";
    case "draft_only": return "Finish the draft in TikTok.";
    case "posting": return "Posting now. Refresh status for results.";
    case "processing": return "Processing. Check the platform for updates.";
    case "failed": return "Posting failed. Check each account before trying again.";
    case "partial": return "Mixed results. Check each platform.";
    case "posted":
      if (enabled.length && enabled.every(target => target.status === "posted" && target.externalPostId?.trim())) {
        return "Published";
      }
  }
  return "Posting unconfirmed. Check each platform.";
}

function focusReview(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "start" });
}

export function SocialClient({
  artistId,
  canManage,
  isOwner,
  initial,
  onRefresh,
  showAccounts = true
}: {
  artistId: string | null;
  canManage: boolean;
  isOwner: boolean;
  initial: SocialWorkspace | null;
  onRefresh?: Dispatch<SetStateAction<SocialWorkspace | null>>;
  showAccounts?: boolean;
}) {
  const apiFetch = scopedApiFetch(artistId);
  // The hub keeps saved posts when a tab switch unmounts the composer.
  const [localWorkspace, setLocalWorkspace] = useState(initial);
  const workspace = onRefresh ? initial : localWorkspace;
  const setWorkspace = onRefresh ?? setLocalWorkspace;
  const [note, setNote] = useState("");
  const [releaseDrop, setReleaseDrop] = useState(false);
  const [songTitle, setSongTitle] = useState("");
  const [listeningLink, setListeningLink] = useState("");
  const link = listeningLink.trim();
  const validLink = /^https?:\/\/\S+$/i.test(link) && URL.canParse(link);
  const draftNote = releaseDrop
    ? [songTitle.trim(), link, note.trim()].filter(Boolean).join("\n")
    : note;
  const readyToDraft = releaseDrop ? Boolean(songTitle.trim()) && validLink : Boolean(note.trim());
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
  const [recapId, setRecapId] = useState<string | null>(null);
  const isRecap = recapId !== null;
  const recapShows = workspace?.recapShows ?? [];
  const recap = recapShows.find((show) => show.id === recapId);
  const [busy, setBusy] = useState<"drop" | "post" | "upload" | null>(null);
  const [error, setError] = useState("");
  const postingRef = useRef(false);
  const [uncertainPostId, setUncertainPostId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [activePost, setActivePost] = useState<SocialPost | null>(defaultActiveSocialPost());
  const reviewRef = useRef<HTMLHeadingElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const receiptRef = useRef<HTMLParagraphElement>(null);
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
  const [planSeeds, setPlanSeeds] = useState<SocialComposerSeed[] | "error" | null>(null);
  const knownEventKey = (workspace?.events ?? []).map((row) => row.id).join(",");

  // Get started links here. The form can arrive after the browser tries to follow the fragment.
  useEffect(() => {
    if (window.location.hash === "#social-composer") document.getElementById("social-composer")?.scrollIntoView({ block: "start" });
  }, []);

  // This week's plan feeds the composer. Picking an item only fills the note.
  useEffect(() => {
    if (!artistId) return;
    let active = true;
    scopedApiFetch(artistId)<SocialWeeklyPlanList>("/manager/social-weekly-plans")
      .then((list) => {
        if (!active) return;
        const current = list.plans.find(plan => plan.artistId === artistId && plan.weekStart === list.currentWeekStart);
        setPlanSeeds(list.artistId !== artistId || current?.unreadable
          ? "error" : socialComposerSeeds(list, knownEventKey ? knownEventKey.split(",") : []));
      })
      .catch(() => { if (active) setPlanSeeds("error"); });
    return () => { active = false; };
  }, [artistId, knownEventKey]);

  function applySeed(seed: SocialComposerSeed) {
    setRecapId(null);
    setReleaseDrop(false);
    setNote(seed.note);
    setEventId(seed.eventId ?? "");
    noteRef.current?.focus();
    noteRef.current?.scrollIntoView({ block: "center" });
  }
  const campaign = activePost && campaignDraft(activePost);
  const approvedForExport = activePost && approvedWithoutAccount(activePost);
  useEffect(() => {
    focusReview(receiptRef.current ?? reviewRef.current);
  }, [activePost?.id, approvedForExport]);
  const noDestination = activePost && awaitingApproval(activePost) && drafts.some(target => target.enabled) &&
    drafts.every(target => !target.enabled || (!target.accountExternalId && !target.accountLabel));
  const approveBlock = socialApproveBlockReason(activePost, drafts);
  const approveEnabled = isOwner && busy === null && activePost !== null &&
    uncertainPostId !== activePost.id && approveBlock === null && approvalAllowed;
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
    setRecapId(null);
    setNote("");
    setReleaseDrop(false);
    setSongTitle("");
    setListeningLink("");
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "The file could not be stored.");
      setMediaAssetId(null);
      setUploadProgress(null);
    } finally {
      setBusy(null);
    }
  }

  async function drop() {
    if (!canManage) return;
    setBusy("drop");
    setError("");
    setNotice("");
    try {
      const created = await apiFetch<SocialPost>("/social/drops", {
        method: "POST",
        json: {
          note: recap ? `Post-show recap at ${recap.locationName}` : draftNote,
          preset: isRecap ? "recap" : undefined,
          mediaAssetId: mediaAssetId || undefined,
          mediaUrl: mediaAssetId ? undefined : mediaUrl.trim() || undefined,
          mediaKind,
          eventId: isRecap ? recap?.id : eventId || undefined
        }
      });
      keepPost(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t draft captions. Check your note and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function approveAndPost() {
    if (!approvalAllowed || !activePost || postingRef.current || uncertainPostId === activePost.id) return;
    if (!approveEnabled) return;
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
          targets: drafts.map((row) => ({
            id: row.id,
            enabled: row.enabled,
            caption: row.caption,
            title: row.title ?? undefined,
            tags: row.tags,
            includeFacebookEvent: row.includeFacebookEvent,
            selectedVariantIndex: row.selectedVariantIndex ?? 0
          }))
        }
      });
      keepPost(posted);
      resetComposerForNewDrop();
      if (!approvedWithoutAccount(posted)) {
        setNotice(socialApprovalNotice(posted.targets));
      }
    } catch {
      setUncertainPostId(activePost.id);
      setError(SOCIAL_APPROVAL_UNCERTAIN);
    } finally {
      postingRef.current = false;
      setBusy(null);
    }
  }

  async function refreshStatus() {
    try {
      await reloadWorkspaceFromServer();
      setError("");
    } catch {
      setError("Status could not be refreshed. The send outcome is still unconfirmed.");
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

  const savedDrafts = workspace.posts.filter(isDraft);
  const recentPosts = workspace.posts.filter(post => !isDraft(post));
  const firstReview = savedDrafts.find(awaitingApproval);

  const postList = (posts: SocialPost[]) => (
    <ul className="divide-y divide-[var(--border-strong)]">
      {posts.map(post => {
        const platforms = post.targets.filter(target => target.enabled || (post.status === "draft" && target.isDraftOnly));
        const savedCampaign = campaignDraft(post);
        const showTitle = savedCampaign && post.showTitle;
        const title = showTitle || post.note;
        const review = awaitingApproval(post);
        const primary = post === firstReview && !activePost;
        return (
          <li key={post.id} className="flex items-center justify-between gap-3 py-2 sm:py-3">
            <div className="min-w-0">
              <button
                type="button"
                id={`post-${post.id}`}
                className="line-clamp-2 min-h-11 min-w-11 text-left font-semibold hover:text-[var(--accent-hover)] disabled:opacity-45"
                aria-label={title}
                aria-describedby={`status-${post.id} action-${post.id}`}
                disabled={busy !== null}
                onClick={() => {
                  setNotice("");
                  if (post.id === activePost?.id) return focusReview(reviewRef.current);
                  setActivePost(post);
                  setDrafts(post.targets);
                }}
              >
                {title}
              </button>
              <div id={`status-${post.id}`} className="text-sm text-[var(--text-secondary)]">
                <p>{platforms.map(target => PLATFORM_LABEL[target.platform]).join(" · ")}{showTitle ? ` · ${savedCampaign.goal}` : null}</p>
                <p className="mt-1">{post.id === uncertainPostId ? "Refresh status before trying again." : postStatus(post, canManage)}</p>
              </div>
            </div>
            <label id={`action-${post.id}`} htmlFor={`post-${post.id}`}
              className={`${primary ? "sb-btn-primary" : review ? "sb-btn-secondary" : "sb-btn-ghost"} shrink-0 cursor-pointer ${busy ? "opacity-45" : ""}`}>
              {review ? "Review" : "View"}
            </label>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="space-y-6 [overflow-wrap:anywhere]">
      <section>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">
            {savedDrafts.length ? `Drafts (${savedDrafts.length})`
              : recentPosts.length ? "No drafts to review" : "No drafts or posts yet"}
          </h2>
          {canManage && workspace.posts.length > 0 ? (
            <a href="#social-composer" className={savedDrafts.length ? "sb-btn-ghost" : "sb-btn-primary"}>New post</a>
          ) : null}
        </div>
        {savedDrafts.length ? postList(savedDrafts) : (
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {canManage ? "Write a note or choose a post-show recap, then select Draft captions." : "A band member can start a new post."}
          </p>
        )}
      </section>

      <section data-testid="social-plan-seeds">
        <h2 className="text-lg font-semibold">This week’s plan</h2>
        {planSeeds === "error" ? (
          <p role="alert" className="mt-1 text-sm text-[var(--danger)]">This week’s plan didn’t load. Reload to try again.</p>
        ) : !planSeeds?.length ? (
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {planSeeds ? "No items planned for this week." : "Loading this week’s plan…"}
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {planSeeds.map(seed => {
              const details = (
                <span className="block min-w-0">
                  <span className="block text-[var(--text-secondary)]">
                    {seed.dueOn ? bandDayLabel(seed.dueOn) : "No date set"} · {seed.planStatus === "approved" ? "Plan approved" : "Plan needs approval"}
                  </span>
                  <span className="mt-1 block">{seed.title}</span>
                  {canManage ? <span className="mt-2 block text-[var(--accent)]">Use in a new post</span> : null}
                </span>
              );
              return (
                <li key={seed.itemId} className="text-sm">
                  {canManage ? (
                    <button
                      type="button"
                      className="sb-btn-secondary min-h-11 w-full justify-start px-3 text-left text-sm"
                      disabled={busy !== null}
                      onClick={() => applySeed(seed)}
                    >
                      {details}
                    </button>
                  ) : details}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {recentPosts.length ? (
        <section>
          <h2 className="text-lg font-semibold">Recent posts</h2>
          {postList(recentPosts)}
        </section>
      ) : null}

      <SurfaceCard id="social-composer" className="scroll-mt-4" data-testid="social-composer">
        <h2 className="text-lg font-semibold">New post</h2>
        <div className="mt-4 grid gap-4">
          <div>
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
              className={`flex min-h-11 w-full items-center justify-center rounded-lg border border-dashed px-4 py-3 text-left hover:border-[var(--accent)] disabled:opacity-45 ${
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
              <span className="text-sm font-medium">
                Add a photo or video
                <span className="block text-xs text-[var(--text-muted)]">Optional · Videos up to 2 GB</span>
              </span>
            </button>
            {uploadProgress !== null ? (
              <div className="mt-3" data-testid="social-upload-progress">
                <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <div
                    className="h-full bg-[var(--accent)]"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
                <p role="status" className="mt-1 text-xs text-[var(--text-secondary)]">
                  {mediaAssetId ? `Stored ${localFileName}` : `Uploading ${uploadProgress}%`}
                </p>
              </div>
            ) : null}
            {localPreview && mediaKind === "photo" ? (
              <img src={localPreview} alt="" width={320} height={192} loading="lazy" className="mt-3 max-h-48 rounded-lg border border-[var(--border)] object-contain" />
            ) : null}
            {localPreview && mediaKind === "video" ? (
              <video src={localPreview} controls className="mt-3 max-h-48 w-full rounded-lg border border-[var(--border)]" />
            ) : null}
          </div>
          <div className="text-sm">
            <label htmlFor="social-caption-preset" className="text-[var(--text-secondary)]">Caption preset</label>
            <select
              id="social-caption-preset"
              className="sb-select mt-1"
              value={isRecap ? "recap" : "note"}
              onChange={(event) => {
                setReleaseDrop(false);
                setRecapId(event.target.value === "recap" ? "" : null);
              }}
              disabled={!canManage || busy !== null}
            >
              <option value="note">From a note</option>
              <option value="recap">Post-show recap</option>
            </select>
          </div>
          {isRecap && (recapShows.length ? (
            <div className="min-w-0 text-sm">
              <label htmlFor="social-past-show" className="text-[var(--text-secondary)]">Past show</label>
              <select
                id="social-past-show"
                className="sb-select mt-1"
                value={recapId}
                onChange={(event) => setRecapId(event.target.value)}
                disabled={!canManage || busy !== null}
              >
                <option value="">Choose a past show</option>
                {recapShows.map((show) => {
                  const day = bandInstantDay(show.startsAt, show.timezone);
                  return (
                    <option key={show.id} value={show.id}>
                      {show.locationName}{day ? ` · ${bandShortDayLabel(day)}` : ""}
                    </option>
                  );
                })}
              </select>
            </div>
          ) : (
            <p className="text-sm text-[var(--text-secondary)]">
              No past shows with a venue. Add a venue to a confirmed or completed gig in Shows, then reload.
            </p>
          ))}
          {!isRecap && (
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                className="size-6 accent-[var(--accent)]"
                checked={releaseDrop}
                disabled={!canManage || !hydrated}
                onChange={(event) => setReleaseDrop(event.target.checked)}
              />
              Release Drop
            </label>
          )}
          {releaseDrop ? (
            <>
              <label className="block text-sm">
                <span className="text-[var(--text-secondary)]">Song title</span>
                <input className="sb-input mt-1" required value={songTitle}
                  onChange={(event) => setSongTitle(event.target.value)} />
              </label>
              <label className="block text-sm">
                <span className="text-[var(--text-secondary)]">Listening link</span>
                <input className="sb-input mt-1" type="url" required value={listeningLink}
                  onChange={(event) => setListeningLink(event.target.value)} />
              </label>
              {link && !validLink ? (
                <p role="alert" className="text-sm text-[var(--danger)]">Enter a full link starting with https:// or http://.</p>
              ) : null}
            </>
          ) : null}
          <div className="text-sm" hidden={isRecap}>
            <label htmlFor="social-note" className="text-[var(--text-secondary)]">Note{releaseDrop ? " (optional)" : ""}</label>
            <textarea
              id="social-note"
              ref={noteRef}
              className="sb-input mt-1 min-h-28"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Live at Example Hall on Friday"
              disabled={!canManage}
            />
          </div>
          {releaseDrop ? (
            <div className="min-w-0 text-sm">
              <h3 id="release-preview" className="font-medium">Release Drop preview</h3>
              <output aria-labelledby="release-preview" className="mt-1 block whitespace-pre-wrap [overflow-wrap:anywhere]">
                {draftNote || "Enter the song title and listening link to preview your post."}
              </output>
            </div>
          ) : null}
          <label className="block text-sm">
            <span className="text-[var(--text-secondary)]">Public media link (optional)</span>
            <input
              className="sb-input mt-1"
              value={mediaUrl}
              onChange={(event) => setMediaUrl(event.target.value)}
              placeholder="Only if the file already lives on the web"
              disabled={!canManage || Boolean(mediaAssetId)}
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
            <label className={isRecap ? "hidden" : "block text-sm"}>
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
          {!isRecap && selectedEvent ? (
            <p className="text-xs text-[var(--text-muted)]" data-testid="social-recorded-show">
              Using details from {selectedEvent.title}
              {selectedEvent.locationName ? ` · ${selectedEvent.locationName}` : ""}
            </p>
          ) : null}
          <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-[var(--text-secondary)]">
            {!isRecap && <span>{workspace.voiceLabel}</span>}
            <span data-testid="social-publishing-status">{publishingStatus.label}</span>
            <span data-testid="social-caption-source">
              {!isRecap && workspace.captionDrafting?.llmReady ? "AI captions" : "Template captions"}
            </span>
          </p>
          <button
            type="button"
            className="sb-btn-primary min-h-11 px-4 text-sm font-medium"
            onClick={() => void drop()}
            disabled={!canManage || (isRecap ? !recap : !readyToDraft) || busy !== null || (uploadProgress !== null && uploadProgress < 100)}
          >
            {busy === "drop" ? "Drafting…" : "Draft captions"}
          </button>
        </div>
      </SurfaceCard>

      {activePost ? (
        <SurfaceCard elevated>
          <h2 ref={reviewRef} tabIndex={-1} className="scroll-mt-4 text-lg font-semibold">{campaign && activePost.showTitle ? activePost.showTitle : activePost.note}</h2>
          {campaign ? (
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{activePost.showTitle ? `Saved draft · ${campaign.goal}` : "Saved caption"}</p>
          ) : (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">Per-platform preview</h3>
              <button type="button" className="sb-btn-ghost" disabled={busy !== null} onClick={() => void refreshStatus()}>
                Refresh status
              </button>
            </div>
          )}
          {activePost.captionNotice && awaitingApproval(activePost) ? (
            <p className="mt-2 text-sm text-[var(--text-secondary)]" data-testid="social-caption-notice">
              {activePost.captionSource === "template" || activePost.captionNotice.includes("no LLM key is set")
                ? "Review the template captions before approval." : "Choose and edit a caption for each platform."}
            </p>
          ) : null}
          {!campaign && !approvedForExport && !awaitingApproval(activePost) ? (
            <p className="mt-2 text-sm text-[var(--text-secondary)]" data-testid="social-approve-blocked">
              {approveBlock === "already_posted"
                ? <span data-testid="social-already-posted">{postStatus(activePost, canManage)}</span>
                : postStatus(activePost, canManage)}
            </p>
          ) : null}
          {!isOwner && awaitingApproval(activePost) ? (
            <p className="mt-3 text-sm text-[var(--text-muted)]">
              {noDestination ? "Only an owner can approve for export." : "Only an owner can approve and post."}
            </p>
          ) : null}
          {awaitingApproval(activePost) && !approveBlockReason ? (
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              {noDestination
                ? "No social account is connected for these captions. After approval, choose Download CSV."
                : publishingStatus.detail}
            </p>
          ) : null}
          {activePost.media ? (
            <div className="mt-4">
              <p className="text-sm text-[var(--text-secondary)]">{campaign ? "Saved media" : "Media for this approval"} · {activePost.media.filename}</p>
              {activePost.media.kind === "video" ? (
                <video controls className="mt-2 max-h-64 w-full rounded-lg" src={activePost.media.publicUrl.startsWith("/") ? `${publicApiBaseUrl()}${activePost.media.publicUrl}` : activePost.media.publicUrl} />
              ) : (
                <img alt="Media for the selected post" width={320} height={256} loading="lazy" referrerPolicy="no-referrer" className="mt-2 max-h-64 rounded-lg object-contain" src={activePost.media.publicUrl.startsWith("/") ? `${publicApiBaseUrl()}${activePost.media.publicUrl}` : activePost.media.publicUrl} />
              )}
            </div>
          ) : null}
          <div className="mt-5 grid gap-4 lg:grid-cols-2">
            {campaign ? (
              <article>
                <h3 className="text-sm font-semibold">{PLATFORM_LABEL[campaign.target.platform]}{campaign.target.accountLabel ? ` · ${campaign.target.accountLabel}` : null}</h3>
                <p className="mt-2 whitespace-pre-wrap text-sm">{campaign.target.caption}</p>
              </article>
            ) : drafts.map((target, index) => (
              <article key={target.id} className="rounded-xl bg-[var(--surface-0)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-semibold">{PLATFORM_LABEL[target.platform]}</h4>
                  <label className="flex min-h-11 min-w-11 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={target.enabled}
                      onChange={(event) => {
                        const next = [...drafts];
                        next[index] = { ...target, enabled: event.target.checked };
                        setDrafts(next);
                      }}
                      disabled={!canEditDraft}
                    />
                    On
                  </label>
                </div>
                {!noDestination && !approvedForExport ? (
                  <p className="mt-1 text-sm text-[var(--text-secondary)]">{target.accountLabel ?? "No connected account"}</p>
                ) : null}
                {(target.captionVariants?.length ?? 0) > 1 ? (
                  <div className="mt-3 flex flex-wrap gap-2" data-testid={`social-caption-variants-${target.platform}`}>
                    {target.captionVariants!.map((variant, variantIndex) => (
                      <button
                        key={`${target.id}-variant-${variantIndex}`}
                        type="button"
                        data-testid={`social-caption-variant-${target.platform}-${variantIndex}`}
                        aria-pressed={(target.selectedVariantIndex ?? 0) === variantIndex}
                        className={`min-h-11 rounded-lg px-3 text-sm ${
                          (target.selectedVariantIndex ?? 0) === variantIndex
                            ? "border border-[var(--accent)] bg-[var(--accent-muted)] font-semibold text-[var(--accent)]"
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
                  <label className="mt-3 block text-sm">
                    YouTube title
                    <input
                      className="sb-input mt-1"
                      value={target.title ?? ""}
                      onChange={(event) => {
                        const next = [...drafts];
                        next[index] = { ...target, title: event.target.value };
                        setDrafts(next);
                      }}
                      disabled={!canEditDraft}
                    />
                  </label>
                ) : null}
                <label htmlFor={`caption-${target.id}`} className="mt-3 block text-sm">
                  {PLATFORM_LABEL[target.platform]} caption
                </label>
                <textarea
                  id={`caption-${target.id}`}
                  className="sb-input mt-1 min-h-32 max-sm:scroll-mb-48 field-sizing-content"
                  rows={6}
                  onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest" })}
                  value={target.caption}
                  onChange={(event) => {
                    const next = [...drafts];
                    next[index] = { ...target, caption: event.target.value };
                    setDrafts(next);
                  }}
                  disabled={!canEditDraft}
                />
                {target.platform === "youtube" ? (
                  <div className="mt-3 space-y-1 text-xs text-[var(--text-muted)]">
                    {!approvedForExport && !noDestination ? <p>YouTube uploads stay private. Publish separately in YouTube Studio.</p> : null}
                    {target.tags.length > 0 && <p className="[overflow-wrap:anywhere]">Tags: {target.tags.join(", ")}</p>}
                  </div>
                ) : null}
                {!approvedForExport && !noDestination && target.platform === "tiktok" ? (
                  <p className="mt-3 text-xs text-[var(--text-muted)]">
                    TikTok sends an inbox draft. Finish it in the TikTok app.
                  </p>
                ) : null}
                <p className="mt-3 text-xs text-[var(--text-secondary)]" data-testid={`social-receipt-${target.platform}`}>
                  {target.status === "scheduled_in_metricool" ? "Check the date and caption in Metricool." : socialReceiptLabel(target)}
                </p>
                {activePost.sendLogs.filter(log => log.platform === target.platform).map(log => (
                  <ProvenanceBadge provenance={socialSendProvenance(log, workspace.demoLocked)} key={log.id} />
                ))}
                {target.lastError ? (
                  <p className="mt-3 text-xs text-rose-200">{target.lastError}</p>
                ) : null}
              </article>
            ))}
          </div>
          {campaign ? (
            canManage ? (
              <a href={campaign.href} className="sb-btn-primary mt-4 w-full sm:w-auto">Open show campaign</a>
            ) : null
          ) : approvedForExport ? (
            <p ref={receiptRef} tabIndex={-1} role="status" className="mt-4 scroll-mt-4 rounded-lg bg-[var(--accent-muted)] p-3 text-sm text-[var(--text-primary)]">
              {socialApprovalNotice(activePost.targets)}
            </p>
          ) : (
            <div
              data-social-approval
              className="sticky bottom-3 z-10 mt-4 w-full max-sm:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] max-sm:bg-[var(--surface-2)] max-sm:py-3 sm:static sm:flex sm:justify-end"
            >
              <button
                type="button"
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-sm font-semibold text-slate-950 disabled:bg-[var(--surface-0)] disabled:text-[var(--text-secondary)] sm:w-auto"
                onClick={() => void approveAndPost()}
                disabled={!approveEnabled}
                data-testid="social-approve-and-post"
              >
                {busy === "post" ? (noDestination ? "Approving…" : "Posting…")
                  : activePost.status === "posted" ? "Already posted"
                  : activePost.status === "simulated" ? "Simulation complete"
                  : approveBlockReason ? "Approval unavailable"
                  : noDestination ? "Approve for export" : "Approve & post"}
              </button>
              <button
                type="button"
                className="hidden"
                tabIndex={-1}
                aria-hidden
                disabled={!approvalAllowed || busy !== null || uncertainPostId === activePost.id}
              />
            </div>
          )}
          {isOwner && artistId && ["approved", "executed"].includes(activePost.approval?.status ?? "") ? (
            <MetricoolCopy
              key={JSON.stringify([artistId, activePost.id, activePost.approvalRequestId, activePost.reviewFingerprint])}
              artistId={artistId}
              postId={activePost.id}
            />
          ) : null}
        </SurfaceCard>
      ) : null}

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
        <h2 className="text-lg font-semibold">Download approved captions</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Choose the month {workspace.artist.name} approved the captions, in the band’s time zone.
        </p>
        <form action={`${publicApiBaseUrl()}/social/export.csv`} method="get" className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <input type="hidden" name="artistId" value={artistId} />
          <label className="min-w-0 text-sm">
            <span className="text-[var(--text-secondary)]">Approval month</span>
            <input className="sb-input mt-1 min-w-0" type="month" name="month" required placeholder="YYYY-MM" pattern="[0-9]{4}-(0[1-9]|1[0-2])" />
          </label>
          <button type="submit" className="sb-btn-secondary">Download CSV</button>
        </form>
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
            { provider: "youtube_publish" as const, label: "YouTube upload", ready: workspace.connect.youtube_publish }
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
