import type { ApprovalLifecycleItem } from "@/lib/types";

export function campaignRetryHref(approval: ApprovalLifecycleItem): string | null {
  const summary = approval.deliverySummary;
  if (!approval.campaignId || !approval.executionAttemptedAt || approval.actionType !== "outbound_email_send_batch" ||
      approval.lifecycleStage !== "failed_needs_reconciliation" || !summary || summary.failed === 0 ||
      summary.total !== summary.sent + summary.failed) return null;
  return `/booking-campaigns#campaign-${encodeURIComponent(approval.campaignId)}`;
}
