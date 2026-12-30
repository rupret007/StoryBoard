import { SHOW_PROMOTION_APPROVAL, showPromotionHref } from "@storyboard/shared";
import type { ApprovalLifecycleItem } from "@/lib/types";

export function PromotionReview({ approval }: { approval: ApprovalLifecycleItem }) {
  const change = approval.promotionTimeChange;
  if (approval.actionType !== SHOW_PROMOTION_APPROVAL || !approval.eventId) return null;
  return (
    <div className="mt-2 text-sm">
      {change ? (
        <p role="status" className="text-[var(--warning)]">
          <strong>Show time changed.</strong> This draft says {change.saved}. The show now starts {change.current}.
        </p>
      ) : null}
      <a className="inline-flex min-h-11 items-center underline" href={showPromotionHref(approval.eventId)}>
        Open promotion kit
      </a>
    </div>
  );
}
