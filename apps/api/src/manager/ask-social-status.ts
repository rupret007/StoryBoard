import {
  SHOW_PROMOTION_TASK_PREFIX,
  SOCIAL_STATUS_PANEL_VERSION,
  bandAddDays,
  bandDay,
  bandDayLabel,
  bandInstantDay,
  bandTimeZone,
  scrubCopiedField,
  socialScheduleNote,
  showPromotionHref,
  socialReceiptIsConfirmedPublic,
  socialReceiptLabel,
  socialTargetReceiptStatus,
  projectSocialReceiptOutcome,
  readYouTubeReceipt,
  readYouTubeRelease,
  youtubeReceiptDetail,
  youtubeReceiptStatus,
  utcCalendarDateInputValue,
  type SocialStatusPanel,
  type SocialStatusSavedReferenceItem
} from "@storyboard/shared";

const DAY_MS = 86_400_000;
const SOCIAL_HREF = "/social";
const SHOWN = 5;
const WINDOW_DAYS = 14;
const NOT_PUBLIC = new Set(["simulated", "private_upload", "processing", "draft_only", "scheduled_in_metricool"]);
const STUCK = new Set(["unknown", "failed", "sending", "refused"]);
const PLATFORM_LABEL: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok"
};
const EMPTY_NOTE = "No confirmed public post, pending social approval, stuck receipt, promotion-kit task, or saved reference is recorded for this band.";
const TRUNCATION_NOTE = "Showing the 100 most recently updated posts for this band. Older posts are not included here.";

export type SocialStatusEvidence = {
  id: string;
  label: string;
  href: string;
  summary: string;
  facts: Record<string, string | number | boolean | null>;
};

export type SocialStatusPost = {
  id: string;
  artistId?: string | null;
  note?: string | null;
  /** Legacy post-level Metricool reference. Never shown as a date, caption, or platform claim. */
  metricoolPostId?: string | null;
  targets?: SocialStatusTarget[] | null;
  sendLogs?: SocialStatusLog[] | null;
};

export type SocialStatusTarget = {
  id: string;
  platform?: string | null;
  status?: string | null;
  externalPostId?: string | null;
  enabled?: boolean | null;
  /** The saved brand/account this target is bound to, if any. */
  accountId?: string | null;
  youtubeRelease?: unknown;
  youtubeSourceTargetId?: string | null;
  /** Last state read back from YouTube. */
  youtubeReceipt?: unknown;
};

export type SocialStatusLog = {
  id: string;
  artistId?: string | null;
  targetId?: string | null;
  platform?: string | null;
  outcome?: string | null;
  adapterMode?: string | null;
  externalPostId?: string | null;
  attemptedAt?: Date | string | null;
  requestSummary?: unknown;
};

export type SocialStatusApproval = {
  id: string;
  artistId?: string | null;
  title?: string | null;
  status?: string | null;
  actionType?: string | null;
  eventArtistId?: string | null;
};

export type SocialStatusTask = {
  id: string;
  artistId?: string | null;
  title?: string | null;
  status?: string | null;
  dueAt?: Date | string | null;
  sourceKey?: string | null;
  eventId?: string | null;
  eventArtistId?: string | null;
  eventTitle?: string | null;
  eventTimeZone?: string | null;
};

export type SocialStatusSnapshot = {
  id: string;
  artistId?: string | null;
  platform?: string | null;
  capturedAt?: Date | string | null;
};

export type SocialStatusRead = {
  answer: string;
  evidence: SocialStatusEvidence[];
  panel: SocialStatusPanel;
};

type ConfirmedPost = {
  postId: string;
  label: string;
  platform: string;
  at: Date;
  daysAgo: number;
};

function rowsOf<T>(rows: readonly T[] | null | undefined): T[] {
  return Array.isArray(rows) ? rows.filter((row): row is T => Boolean(row) && typeof row === "object") : [];
}

function sameBand(artistId: string, rowArtistId: string | null | undefined) {
  return rowArtistId === artistId;
}

function instant(value: Date | string | null | undefined): Date | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function platformLabel(platform: string | null | undefined) {
  const key = platform?.trim().toLowerCase() ?? "";
  return PLATFORM_LABEL[key] ?? "Social";
}

function shortText(value: string | null | undefined, fallback: string) {
  const text = scrubCopiedField(value).slice(0, 80).trim();
  return text || fallback;
}

function agePhrase(days: number) {
  if (days <= 0) return "today";
  if (days === 1) return "1 day ago";
  return `${days} days ago`;
}

function daysSince(at: Date, now: Date) {
  const elapsed = now.getTime() - at.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) return 0;
  return Math.floor(elapsed / DAY_MS);
}

function evidence(id: string, label: string, href: string, summary: string, facts: SocialStatusEvidence["facts"]): SocialStatusEvidence {
  return { id, label, href, summary, facts };
}

function logsForTarget(target: SocialStatusTarget, logs: readonly SocialStatusLog[], artistId: string) {
  return logs
    .filter((log) => sameBand(artistId, log.artistId) && (log.targetId === target.id || (!log.targetId && log.platform === target.platform)))
    .sort((left, right) => {
      const delta = (instant(right.attemptedAt)?.getTime() ?? 0) - (instant(left.attemptedAt)?.getTime() ?? 0);
      return delta || left.id.localeCompare(right.id);
    });
}

function section(title: string, lines: string[]) {
  if (!lines.length) return "";
  const shown = lines.slice(0, SHOWN);
  const more = lines.length > SHOWN ? ["Open /social for the rest."] : [];
  return [title, ...shown.map((line) => `• ${line}`), ...more].join("\n");
}

// Local references are scoped to this band. The external ID alone proves
// neither current ownership nor publication. Group across all visible posts.
function scheduleReferences(artistId: string, posts: SocialStatusPost[]): SocialStatusSavedReferenceItem[] {
  const references = new Map<string, Map<string, Set<string>>>();
  const mismatches = new Set<string>();
  const disabled = new Set<string>();
  const available = new Set<string>();
  for (const post of posts) {
    if (!sameBand(artistId, post.artistId)) continue;
    const targets = rowsOf(post.targets);
    const enabled = targets.filter(target => target.enabled === true);
    const id = post.metricoolPostId?.trim();
    if (id) {
      if (!references.has(id)) references.set(id, new Map());
      if (targets.length && !enabled.length) disabled.add(id);
      else available.add(id);
    }
    for (const target of enabled) {
      if (target.status !== "scheduled_in_metricool") continue;
      // Re-sync replaces the post reference but leaves existing target IDs intact.
      const external = target.externalPostId?.trim();
      if (id && external && external !== id) {
        mismatches.add(id);
        continue;
      }
      const key = id || external;
      if (!key) continue;
      available.add(key);
      const platforms = references.get(key) ?? new Map<string, Set<string>>();
      const platform = platformLabel(target.platform);
      const accounts = platforms.get(platform) ?? new Set<string>();
      accounts.add(target.accountId?.trim() ?? "");
      platforms.set(platform, accounts);
      references.set(key, platforms);
    }
  }
  const items = Array.from(references, ([key, platforms], index): SocialStatusSavedReferenceItem => {
    const item = { id: "schedule-" + (index + 1), href: SOCIAL_HREF } as const;
    if (mismatches.has(key)) return {
      ...item, reason: "mismatched_reference", summary: "Post and target references differ. Check the latest calendar entry."
    };
    if (disabled.has(key) && !available.has(key)) return {
      ...item, reason: "disabled_targets", summary: "Saved reference with no enabled targets. Check whether it is still scheduled."
    };
    const ambiguous = Array.from(platforms.values()).some(accounts => accounts.size > 1);
    const names = Array.from(platforms.keys()).sort().join(", ");
    const summary = ambiguous ? "Account ownership is unclear. Verify the account in Metricool."
      : names ? names + " listed locally. Check the calendar." : "Platform unverified. Check the original post.";
    return {
      ...item, summary,
      reason: ambiguous ? "ambiguous_ownership" : names ? "recorded_target" : "legacy_reference"
    };
  });
  const priority = (item: SocialStatusSavedReferenceItem) =>
    item.reason === "mismatched_reference" || item.reason === "ambiguous_ownership" ? 0 : 1;
  return items.sort((left, right) => priority(left) - priority(right));
}

/**
 * Read-only social status for one band.
 * Promotion-kit due days are the UTC calendar day stored by the kit (the venue's local day),
 * compared with today in that show's timezone.
 */
export function presentSocialStatus(input: {
  artistId: string;
  now: Date;
  publishRequest?: boolean;
  posts?: SocialStatusPost[] | null;
  approvals?: SocialStatusApproval[] | null;
  tasks?: SocialStatusTask[] | null;
  snapshots?: SocialStatusSnapshot[] | null;
  metricool?: { blogId: string } | null;
  /** True when the 100-row post read may be missing older posts. */
  postsTruncated?: boolean;
}): SocialStatusRead {
  const artistId = input.artistId;
  const now = input.now;
  const evidenceRows: SocialStatusEvidence[] = [];
  let confirmed: ConfirmedPost | null = null;
  const stuck: string[] = [];
  const stuckItems: SocialStatusPanel["stuckReceipts"]["items"] = [];
  const notPublic: string[] = [];
  const youtubeReleases: NonNullable<SocialStatusPanel["youtubeReleases"]>["items"] = [];
  const seenReceipt = new Set<string>();
  const savedReferenceItems = scheduleReferences(artistId, rowsOf(input.posts));
  const savedReferences = savedReferenceItems.map(item => item.summary);
  const scheduleNote = socialScheduleNote(input.metricool, savedReferences.length);
  if (savedReferences.length) evidenceRows.push(evidence("schedule", "Calendar review", SOCIAL_HREF, scheduleNote, {
    type: "social_saved_reference", count: savedReferences.length, verified: false
  }));

  // An owner can release an earlier private upload. Its old receipt remains
  // historical evidence, not a second current status for the same video.
  const superseded = new Set<string>();
  for (const post of rowsOf(input.posts)) {
    if (!sameBand(artistId, post.artistId)) continue;
    for (const target of rowsOf(post.targets)) {
      if (target.platform === "youtube" && target.enabled !== false && target.youtubeSourceTargetId &&
          logsForTarget(target, rowsOf(post.sendLogs), artistId)[0]?.adapterMode === "real") {
        superseded.add(target.youtubeSourceTargetId);
      }
    }
  }
  for (const post of rowsOf(input.posts)) {
    if (!sameBand(artistId, post.artistId)) continue;
    const note = shortText(post.note, "Public post");
    const logs = rowsOf(post.sendLogs);
    for (const target of rowsOf(post.targets)) {
      if (target.platform === "youtube" && superseded.has(target.id)) continue;
      const latest = logsForTarget(target, logs, artistId)[0];
      const receipt = latest?.adapterMode === "real" ? readYouTubeReceipt(target) : null;
      if (receipt) {
        // Provider readback decides. A request, a schedule or a passed time never counts as public.
        const state = youtubeReceiptStatus(receipt, now.getTime());
        const publicAt = instant(receipt.publishedAt) ?? instant(receipt.checkedAt);
        if (state === "posted" && publicAt) {
          if (!confirmed || publicAt.getTime() > confirmed.at.getTime()) {
            confirmed = { postId: post.id, label: note, platform: "YouTube", at: publicAt, daysAgo: daysSince(publicAt, now) };
          }
          if (receipt.restrictions.length) {
            const summary = `${note} · YouTube - Public with limits: ${receipt.restrictions.join(", ")}`;
            youtubeReleases.push({ id: target.id, summary, state });
          }
          continue;
        }
        const release = readYouTubeRelease(target.youtubeRelease);
        const zone = release?.visibility === "schedule" ? release.timeZone : null;
        const summary = `${note} · YouTube - ${socialReceiptLabel({ status: state, externalPostId: target.externalPostId ?? null })}. ` +
          youtubeReceiptDetail(receipt, zone) + (receipt.restrictions.length ? ` Limits: ${receipt.restrictions.join(", ")}.` : "");
        if (STUCK.has(state)) {
          stuck.push(summary);
          stuckItems.push({ id: target.id, summary, outcome: state, href: SOCIAL_HREF });
        } else {
          youtubeReleases.push({ id: target.id, summary, state });
        }
        evidenceRows.push(evidence(target.id, "YouTube", SOCIAL_HREF, summary, {
          type: "youtube_receipt", outcome: state, publishAt: receipt.publishAt ?? null, countedAsPosted: false
        }));
        continue;
      }
      const outcome = latest?.outcome ? projectSocialReceiptOutcome({
        outcome: latest.outcome,
        adapterMode: latest.adapterMode ?? null,
        platform: latest.platform ?? target.platform ?? null,
        externalPostId: latest.externalPostId ?? target.externalPostId ?? null,
        requestSummary: latest.requestSummary
      }) : null;
      const status = socialTargetReceiptStatus({
        status: target.status ?? "",
        externalPostId: target.externalPostId ?? null
      }, outcome);
      const at = instant(latest?.attemptedAt);
      if (socialReceiptIsConfirmedPublic({ status: target.status ?? "", externalPostId: target.externalPostId ?? null }, outcome) && at) {
        const daysAgo = daysSince(at, now);
        if (!confirmed || at.getTime() > confirmed.at.getTime() || (at.getTime() === confirmed.at.getTime() && post.id < confirmed.postId)) {
          confirmed = { postId: post.id, label: note, platform: platformLabel(target.platform), at, daysAgo };
        }
        continue;
      }
      if (status === "scheduled_in_metricool" || (!latest && !target.status)) continue;
      const key = latest?.id ?? target.id;
      if (seenReceipt.has(key)) continue;
      seenReceipt.add(key);
      const label = socialReceiptLabel({ status, externalPostId: target.externalPostId ?? null });
      const line = `${shortText(post.note, platformLabel(target.platform))} · ${platformLabel(target.platform)} - ${label}`;
      if (NOT_PUBLIC.has(status)) {
        notPublic.push(line);
        evidenceRows.push(evidence(key, platformLabel(target.platform), SOCIAL_HREF, line, {
          type: "social_receipt", outcome: status, countedAsPosted: false
        }));
      } else if (STUCK.has(status)) {
        stuck.push(line);
        stuckItems.push({ id: key, summary: line, outcome: status, href: SOCIAL_HREF });
        evidenceRows.push(evidence(key, platformLabel(target.platform), SOCIAL_HREF, line, {
          type: "social_receipt", outcome: status, countedAsPosted: false
        }));
      }
    }
  }

  const approvals: string[] = [];
  const approvalItems: SocialStatusPanel["pendingApprovals"]["items"] = [];
  for (const approval of rowsOf(input.approvals)) {
    if (!sameBand(artistId, approval.artistId)) continue;
    if (approval.eventArtistId && approval.eventArtistId !== artistId) continue;
    if (approval.actionType !== "social_post_batch" && approval.actionType !== "show_promotion_review") continue;
    if (approval.status !== "pending" && approval.status !== "proposed") continue;
    const title = shortText(approval.title, "Social approval");
    const line = `${title} - ${approval.status === "proposed" ? "proposed" : "pending"}`;
    approvals.push(line);
    approvalItems.push({
      id: approval.id,
      title,
      status: approval.status === "proposed" ? "proposed" : "pending",
      actionType: approval.actionType === "show_promotion_review" ? "show_promotion_review" : "social_post_batch",
      href: `/approvals#approval-${encodeURIComponent(approval.id)}`
    });
    evidenceRows.push(evidence(approval.id, title, `/approvals#approval-${encodeURIComponent(approval.id)}`, line, {
      type: "social_approval", actionType: approval.actionType, status: approval.status ?? null
    }));
  }

  const kit: string[] = [];
  const kitRows = rowsOf(input.tasks)
    .filter((task) => sameBand(artistId, task.artistId))
    .filter((task) => !task.eventArtistId || task.eventArtistId === artistId)
    .filter((task) => task.status !== "done")
    .filter((task) => typeof task.sourceKey === "string" && task.sourceKey.startsWith(SHOW_PROMOTION_TASK_PREFIX))
    .flatMap((task) => {
      const due = utcCalendarDateInputValue(task.dueAt);
      if (!due || !task.eventId) return [];
      const zone = bandTimeZone(task.eventTimeZone);
      const today = bandDay(now, zone);
      const last = bandAddDays(today, WINDOW_DAYS);
      if (due < today || due > last) return [];
      const title = shortText(task.title, "Promotion task");
      const show = task.eventTitle ? shortText(task.eventTitle, "") : "";
      const when = due === today ? `${bandDayLabel(due)} (today)` : bandDayLabel(due);
      const line = [title, when, show].filter(Boolean).join(" - ");
      return [{
        id: task.id,
        eventId: task.eventId,
        due,
        line,
        title,
        dateLabel: when,
        eventTitle: show || null,
        timeZone: zone,
        timing: due === today ? "today" as const : "upcoming" as const
      }];
    })
    .sort((left, right) => left.due.localeCompare(right.due) || left.id.localeCompare(right.id));
  const kitItems: SocialStatusPanel["promotionKit"]["items"] = [];
  for (const task of kitRows) {
    kit.push(task.line);
    kitItems.push({
      id: task.id,
      title: task.title,
      dueOn: task.due,
      dateLabel: task.dateLabel,
      eventTitle: task.eventTitle,
      timeZone: task.timeZone,
      href: showPromotionHref(task.eventId),
      timing: task.timing
    });
    evidenceRows.push(evidence(task.id, "Promotion kit", showPromotionHref(task.eventId), task.line, {
      type: "promotion_task", dueOn: task.due, timing: task.line.includes("(today)") ? "today" : "upcoming"
    }));
  }

  const importLine = rowsOf(input.snapshots)
    .filter((row) => sameBand(artistId, row.artistId))
    .flatMap((row) => {
      const at = instant(row.capturedAt);
      const day = at ? bandInstantDay(at, "America/Chicago") : null;
      if (!at || !day) return [];
      return [{ at, line: `Last analytics import: ${platformLabel(row.platform)} · ${bandDayLabel(day)}.` }];
    })
    .sort((left, right) => right.at.getTime() - left.at.getTime())[0]?.line;

  const confirmedDate = confirmed
    ? bandDayLabel(bandInstantDay(confirmed.at, "America/Chicago") ?? confirmed.at.toISOString().slice(0, 10))
    : "";
  const confirmedLine = confirmed
    ? `Last confirmed public post: ${confirmed.label} · ${confirmed.platform} · ${confirmedDate} · ${agePhrase(confirmed.daysAgo)}`
    : "";
  if (confirmed) {
    evidenceRows.unshift(evidence(confirmed.postId, confirmed.label, SOCIAL_HREF, confirmedLine, {
      type: "social_post", platform: confirmed.platform, daysAgo: confirmed.daysAgo, confirmed: true
    }));
  }

  const hasDetail = Boolean(confirmedLine || approvals.length || stuck.length || notPublic.length || kit.length ||
    savedReferences.length || youtubeReleases.length);
  const panel: SocialStatusPanel = {
    version: SOCIAL_STATUS_PANEL_VERSION,
    artistId,
    externalWrites: false,
    readOnly: true,
    lastConfirmedPost: confirmed ? {
      postId: confirmed.postId,
      label: confirmed.label,
      platform: confirmed.platform,
      postedAt: confirmed.at.toISOString(),
      dateLabel: confirmedDate,
      daysAgo: confirmed.daysAgo,
      href: SOCIAL_HREF
    } : null,
    daysDark: confirmed ? confirmed.daysAgo : null,
    pendingApprovals: { count: approvalItems.length, href: "/approvals", items: approvalItems },
    stuckReceipts: { count: stuckItems.length, href: SOCIAL_HREF, items: stuckItems },
    ...(youtubeReleases.length ? {
      youtubeReleases: { count: youtubeReleases.length, href: SOCIAL_HREF, items: youtubeReleases.slice(0, SHOWN) }
    } : {}),
    promotionKit: { count: kitItems.length, items: kitItems },
    savedReferences: { count: savedReferenceItems.length, href: SOCIAL_HREF, items: savedReferenceItems.slice(0, SHOWN) },
    empty: !hasDetail,
    emptyDetail: input.postsTruncated ? "No social activity found in the records shown." : EMPTY_NOTE,
    scheduleNote,
    truncated: Boolean(input.postsTruncated)
  };
  const parts = [
    input.publishRequest ? "Nothing was posted." : "",
    hasDetail ? "" : panel.emptyDetail,
    confirmedLine || (hasDetail ? "No confirmed public post is recorded for this band." : ""),
    section("Pending social approvals", approvals),
    section("YouTube, as last checked", youtubeReleases.map((row) => row.summary)),
    section("Stuck receipts", stuck),
    section("Not counted as posted", notPublic),
    section("Promotion kit due in the next 14 days", kit),
    section("Saved references awaiting verification", savedReferences),
    importLine ?? "",
    scheduleNote,
    input.postsTruncated ? TRUNCATION_NOTE : "",
    "Open /social"
  ].filter((part) => part !== "");

  if (!evidenceRows.some((row) => row.href === SOCIAL_HREF)) {
    evidenceRows.push(evidence("social", "Social", SOCIAL_HREF, "Social page", {
      type: "social_status", confirmedPost: Boolean(confirmed)
    }));
  }

  return { answer: parts.join("\n\n"), evidence: evidenceRows.slice(0, 12), panel };
}
