export type SocialReceiptTarget = {
  status: string;
  externalPostId: string | null;
};

const NON_PUBLIC_RECEIPTS = new Set(["simulated", "private_upload", "processing", "draft_only"]);

export type SocialReceiptLog = {
  outcome: string;
  adapterMode?: string | null;
  platform?: string | null;
  externalPostId?: string | null;
  requestSummary?: unknown;
};

/**
 * Honest outcome for one send log.
 * Matches the projection in SocialExecutionService: mock, YouTube, and TikTok
 * receipts are not public posts, and `sent` counts only for a real published delivery.
 */
export function projectSocialReceiptOutcome(log: SocialReceiptLog): string {
  if (log.adapterMode === "mock" && log.externalPostId) return "simulated";
  if (log.externalPostId && log.platform === "youtube" && log.outcome === "sent") return "private_upload";
  if (log.externalPostId && log.platform === "tiktok" && (log.outcome === "sent" || log.outcome === "draft_only")) return "processing";
  const summary = log.requestSummary && typeof log.requestSummary === "object" && !Array.isArray(log.requestSummary)
    ? log.requestSummary as Record<string, unknown>
    : {};
  if (log.outcome === "sent" && (log.adapterMode !== "real" || summary.deliveryState !== "published")) return "unknown";
  return log.outcome;
}

/** Target status after the latest receipt. A stored `posted` without a confirming log stays unconfirmed. */
export function socialTargetReceiptStatus(target: SocialReceiptTarget, outcome: string | null): string {
  if (target.status === "posted" || target.status === "draft_only") {
    if (outcome === "sent") return "posted";
    if (outcome && NON_PUBLIC_RECEIPTS.has(outcome)) return outcome;
    return "unknown";
  }
  return target.status;
}

/** True only for a public post: projected `posted` plus a platform id. */
export function socialReceiptIsConfirmedPublic(target: SocialReceiptTarget, outcome: string | null): boolean {
  return socialTargetReceiptStatus(target, outcome) === "posted" && Boolean(target.externalPostId?.trim());
}

/** An ID alone is never proof that a public post exists. */
export function socialReceiptLabel(target: SocialReceiptTarget): string {
  switch (target.status) {
    case "simulated": return "Simulated - nothing sent";
    case "private_upload": return "Private upload - not public";
    case "processing": return "Processing - publication unconfirmed";
    case "draft_only": return "Inbox draft - finish in TikTok";
    case "scheduled_in_metricool": return "Scheduled in Metricool - not posted from BandDuder";
    case "posted": return target.externalPostId ? "Public post confirmed" : "Publication unconfirmed";
    case "sending": return "Send started - outcome unconfirmed";
    case "unknown": return "Outcome unknown - check the platform before any new approval";
    case "failed": return "Failed - publication unconfirmed";
    case "refused": return "Send refused";
    case "approved": return "Owner approved - no send attempt recorded";
    case "not_attempted": return "No send attempt recorded - review approval status";
    case "skipped": return "Disabled";
    case "cancelled": return "Approval closed - no send attempt recorded";
    case "draft":
    case "pending": return "Awaiting owner approval";
    default: return "Status unconfirmed - refresh to review";
  }
}

export function canApproveSocialPost(input: {
  isOwner: boolean;
  approvalStatus: string | null | undefined;
  postStatus: string;
  hasEnabledTarget: boolean;
}): boolean {
  return input.isOwner && input.hasEnabledTarget &&
    input.approvalStatus === "pending" &&
    ["draft", "pending_approval"].includes(input.postStatus);
}

export const SOCIAL_APPROVED_WITHOUT_ACCOUNT =
  "Captions approved. No social account is connected for this post. Nothing was posted.";

export function socialApprovedWithoutAccount(approval: {
  actionType: string;
  status: string;
  payload?: unknown;
} | null | undefined): boolean {
  if (approval?.actionType !== "social_post_batch" || approval.status !== "executed") return false;
  const result = (approval.payload as { executionResult?: { noConnectedAccount?: boolean } } | null)?.executionResult;
  return result?.noConnectedAccount === true;
}

export const SOCIAL_APPROVAL_UNCERTAIN =
  "The approval response could not be confirmed. A send may have started. Refresh status and check the platform before approving another post.";

/** The approval response includes projected per-account receipts. IDs alone do not prove delivery. */
export function socialApprovalNotice(targets: ReadonlyArray<SocialReceiptTarget & {
  enabled: boolean; platform: string; isDraftOnly: boolean;
}>): string {
  const enabled = targets.filter(row => row.enabled);
  if (enabled.length && enabled.every(row => row.status === "simulated")) {
    return "Simulation only. Nothing was published.";
  }
  const check = "Approval recorded. Check each platform result before sharing or trying again.";
  const inbox = enabled.some(row => row.platform === "tiktok" && row.isDraftOnly &&
    (row.status === "processing" || row.status === "draft_only") && row.externalPostId?.trim());
  return inbox ? check + " If a draft appears in your TikTok inbox, finish it in the app." : check;
}
