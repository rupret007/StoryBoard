import { SHOW_PROMOTION_APPROVAL, showPromotionHref } from "@storyboard/shared";
import type { ApprovalLifecycleItem } from "@/lib/types";

export function PromotionReview({ approval }: { approval: ApprovalLifecycleItem }) {
  const change = approval.promotionTimeChange;
  if (approval.actionType !== SHOW_PROMOTION_APPROVAL || !approval.eventId) return null;
  const missingTime = change?.current === null;
  const href = missingTime
    ? `/operations?tab=events&event=${encodeURIComponent(approval.eventId)}&focus=details`
    : showPromotionHref(approval.eventId);
  return (
    <div className="mt-2 text-sm">
      {change ? (
        <p role="status" className="text-[var(--warning)]">
          <strong>{missingTime ? "Show time unconfirmed." : "Show time changed."}</strong>{" "}
          This draft says {change.saved}.{" "}
          {missingTime ? "Confirm the start time before sharing." : `The show now starts ${change.current}.`}
        </p>
      ) : null}
      <a className="inline-flex min-h-11 items-center underline" href={href}>
        {missingTime ? "Check show details" : "Open promotion kit"}
      </a>
    </div>
  );
}
