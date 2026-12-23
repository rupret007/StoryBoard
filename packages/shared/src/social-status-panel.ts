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

/**
 * A saved post-level reference that is not yet confirmed as a public post.
 * `legacy_reference` is a saved Metricool post id with no active target receipt.
 * `ambiguous_ownership` is a platform where two different saved accounts claim the
 * same external post id, so coverage is not established either way.
 */
export type SocialStatusSavedReferenceItem = {
  id: string;
  summary: string;
  reason: "legacy_reference" | "disabled_targets" | "mismatched_reference" | "recorded_target" | "ambiguous_ownership";
  href: "/social";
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
  /** Provider-checked YouTube releases that are not public yet. Omitted when there are none. */
  youtubeReleases?: {
    count: number;
    href: "/social";
    items: Array<{ id: string; summary: string; state: string }>;
  };
  promotionKit: {
    count: number;
    items: SocialStatusPromotionKitItem[];
  };
  /** Saved scheduling references awaiting verification. Never counted as a public post or platform coverage. */
  savedReferences: {
    count: number;
    href: "/social";
    items: SocialStatusSavedReferenceItem[];
  };
  /** True when this band has no confirmed post, approval, stuck receipt, kit task, or saved reference in the window. */
  empty: boolean;
  emptyDetail: string;
  scheduleNote: string;
  /** True when the 100-row post read may be missing older posts; coverage above is partial, not complete. */
  truncated: boolean;
};
