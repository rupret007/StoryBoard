/**
 * Approve & post is one-shot. A drop that already posted, failed, or is
 * mid-send must not rewrite captions or call a platform again.
 */
export function socialApproveAndPostBlockReason(input: {
  postStatus?: string | null | undefined;
  approvalStatus?: string | null | undefined;
}): string | null {
  const approval = input.approvalStatus ?? "";
  const status = input.postStatus ?? "";
  if (status === "posted") {
    return "This drop already posted. Draft a new one instead of sending again.";
  }
  if (status === "scheduled_in_metricool") {
    return "This drop is already recorded in Metricool. It was not posted from StoryBoard.";
  }
  if (status === "posting") {
    return "This drop is already posting. Refresh status and review its recorded outcome.";
  }
  if (["partial", "unknown", "processing"].includes(status)) {
    return "This drop already has a posting attempt. Check each platform before approving a new drop.";
  }
  if (approval === "failed" || status === "failed") {
    return "This approval already failed. Check each platform before approving a new drop.";
  }
  if (approval === "executed" || ["simulated", "private_upload", "draft_only"].includes(status)) {
    return "This approval has already been used. Review its receipts before drafting a new drop.";
  }
  if (approval === "approved") {
    return "This drop is already approved. Refresh its status before approving again.";
  }
  if (status === "approved" && !["pending", "proposed"].includes(approval)) {
    return "This drop is already approved. Refresh its status before approving again.";
  }
  if (["rejected", "expired"].includes(approval) || status === "cancelled") {
    return "This approval is closed. Draft a new drop for a new review.";
  }
  return null;
}

export function shouldSendSocialTarget(input: {
  enabled: boolean;
  existingExternalPostId?: string | null;
  status?: string | null;
}): boolean {
  const status = input.status ?? "";
  return input.enabled &&
    !Boolean(input.existingExternalPostId?.trim()) &&
    ["draft", "pending"].includes(status);
}
