/**
 * Structured social status for the Manager card.
 * Built by the same read that answers Ask StoryBoard. No model call and no write.
 */
export const SOCIAL_STATUS_PANEL_VERSION = "social_status_panel_v1" as const;

export type SocialStatusConfirmedPost = {
  postId: string;
  label: string;
  platform: string;
  postedAt: string;
  dateLabel: string;
  daysAgo: number;
  href: "/social";
};

export type SocialStatusApprovalItem = {
  id: string;
  title: string;
  status: "pending" | "proposed";
  actionType: "social_post_batch" | "show_promotion_review";
  href: string;
};

export type SocialStatusStuckReceipt = {
  id: string;
  summary: string;
  outcome: string;
  href: "/social";
};

export type SocialStatusPromotionKitItem = {
  id: string;
  title: string;
  dueOn: string;
  dateLabel: string;
  eventTitle: string | null;
  timeZone: string;
  href: string;
  timing: "today" | "upcoming";
};

export type SocialStatusPanel = {
  version: typeof SOCIAL_STATUS_PANEL_VERSION;
  artistId: string;
  externalWrites: false;
  readOnly: true;
  lastConfirmedPost: SocialStatusConfirmedPost | null;
  /** Whole days since the last confirmed public post. Null when none is recorded. */
  daysDark: number | null;
  pendingApprovals: {
    count: number;
    href: "/approvals";
    items: SocialStatusApprovalItem[];
  };
  stuckReceipts: {
    count: number;
    href: "/social";
    items: SocialStatusStuckReceipt[];
  };
  promotionKit: {
    count: number;
    items: SocialStatusPromotionKitItem[];
  };
  /** True when this band has no confirmed post, approval, stuck receipt, or kit task in the window. */
  empty: boolean;
  emptyDetail: string;
  scheduleNote: string;
};
