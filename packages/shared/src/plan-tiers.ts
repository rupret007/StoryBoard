export type PlanTier = "FREE" | "PRO";

export const DEFAULT_NEW_BAND_PLAN_TIER: PlanTier = "FREE";

const proFeatures = [
  "auto_within_rules", "batch_weekly_plan", "usage_csv_export",
  "multi_member_roles", "settlement_splits",
  "auto_booking_email_replies", "auto_social_posts", "auto_social_replies",
  "booking_waves", "weekly_social_plan", "batch_plan_approval",
  "show_advance_automation", "weekly_brief", "settlement",
  "usage_csv", "member_roles", "priority_support"
] as const;

export type PlanFeature = typeof proFeatures[number];
export type WindowLimit = Readonly<{ daily: number; monthly: number }>;
export type TierLimits = Readonly<{
  managerCalls: WindowLimit;
  captionCalls: WindowLimit;
  totalTokens: WindowLimit;
  outputTokens: WindowLimit;
  autoBookingEmailReplies: WindowLimit;
  autoSocialPosts: WindowLimit;
  autoSocialReplies: WindowLimit;
  monthlyAiMicroUsd: number;
}>;

type Tier = Readonly<{
  name: string;
  tagline: string;
  highlights: readonly string[];
  monthlyPriceCents: number;
  features: readonly PlanFeature[];
  limits: TierLimits;
}>;

const cap = (daily: number, monthly: number): WindowLimit =>
  Object.freeze({ daily, monthly });

export const PLAN_TIERS: Readonly<Record<PlanTier, Tier>> = Object.freeze({
  FREE: Object.freeze({
    name: "Free",
    tagline: "Run rehearsal and play the show.",
    highlights: Object.freeze([
      "One band workspace",
      "Unlimited shows and setlists",
      "Offline Stage Mode and Show Day packets",
      "Contacts, venues and a booking pipeline with reminders",
      "Draft only and Approve first modes"
    ]),
    monthlyPriceCents: 0, features: Object.freeze([]),
    limits: Object.freeze({
      managerCalls: cap(5, 40), captionCalls: cap(3, 15),
      totalTokens: cap(30_000, 180_000), outputTokens: cap(5_000, 30_000),
      autoBookingEmailReplies: cap(0, 0), autoSocialPosts: cap(0, 0),
      autoSocialReplies: cap(0, 0), monthlyAiMicroUsd: 100_000
    })
  }),
  PRO: Object.freeze({
    name: "Pro",
    tagline: "Give Duder the routine work. Keep the big calls.",
    highlights: Object.freeze([
      "Everything in Free",
      "Auto within rules for eligible social posts with live publishing enabled",
      "Simulated booking email and social comment replies",
      "Booking follow ups, batch weekly plans and approvals",
      "Show day prep and a weekly Duder brief",
      "Show settlement and member splits",
      "Team roles, usage CSV export and priority support"
    ]),
    monthlyPriceCents: 1000, features: Object.freeze(proFeatures),
    limits: Object.freeze({
      managerCalls: cap(60, 600), captionCalls: cap(20, 120),
      totalTokens: cap(200_000, 2_400_000), outputTokens: cap(35_000, 400_000),
      autoBookingEmailReplies: cap(10, 100), autoSocialPosts: cap(3, 40),
      autoSocialReplies: cap(15, 150), monthlyAiMicroUsd: 1_300_000
    })
  })
});

export const PLAN_COMPARISON_ROWS = [
  ["Shows and setlists", "Unlimited", "Unlimited"],
  ["Offline Stage Mode", "Included", "Included"],
  ["Draft only and Approve first", "Included", "Included"],
  ["Duder calls per month", PLAN_TIERS.FREE.limits.managerCalls.monthly, PLAN_TIERS.PRO.limits.managerCalls.monthly],
  ["Caption calls per month", PLAN_TIERS.FREE.limits.captionCalls.monthly, PLAN_TIERS.PRO.limits.captionCalls.monthly],
  ["Auto within rules", "No", "Eligible social posts with live publishing enabled"],
  ["Simulated booking email and social comment replies", "Review drafts", "Preview simulated replies"],
  ["Batch weekly plans", "No", "Included"],
  ["Settlement splits", "No", "Included"],
  ["Team roles", "No", "Included"],
  ["Usage CSV export", "No", "Included"],
  ["Priority support", "No", "Included"]
] as const;

export function normalizePlanTier(raw: unknown): PlanTier {
  if (raw == null) return "PRO";
  const plan = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return plan === "pro" || plan === "pilot" ? "PRO" : "FREE";
}

export function canUseFeature(tier: PlanTier, feature: PlanFeature): boolean {
  return PLAN_TIERS[normalizePlanTier(tier)].features.includes(feature);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function amount(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

export function getTierLimits(tier: PlanTier, overrideJson?: unknown): TierLimits {
  const defaults = PLAN_TIERS[normalizePlanTier(tier)].limits;
  if (!overrideJson) return defaults;
  const raw = record(overrideJson);
  const caps = record(record(raw.entitlementV1).caps);
  function window(key: Exclude<keyof TierLimits, "monthlyAiMicroUsd">): WindowLimit {
    const base = defaults[key];
    const value = raw[key] ?? (key === "totalTokens" ? raw.managerTokens : undefined);
    const override = record(value);
    const ceiling = record(caps[key]);
    const monthly = Math.min(amount(override.monthly, base.monthly), amount(ceiling.monthly, Number.MAX_SAFE_INTEGER));
    const daily = Math.min(amount(override.daily ?? value, base.daily), amount(ceiling.daily, Number.MAX_SAFE_INTEGER));
    return cap(Math.min(daily, monthly), monthly);
  }
  const total = window("totalTokens");
  const output = window("outputTokens");
  return Object.freeze({
    managerCalls: window("managerCalls"),
    captionCalls: window("captionCalls"),
    totalTokens: total,
    outputTokens: cap(Math.min(output.daily, total.daily), Math.min(output.monthly, total.monthly)),
    autoBookingEmailReplies: window("autoBookingEmailReplies"),
    autoSocialPosts: window("autoSocialPosts"),
    autoSocialReplies: window("autoSocialReplies"),
    monthlyAiMicroUsd: Math.min(defaults.monthlyAiMicroUsd, amount(caps.monthlyAiMicroUsd, defaults.monthlyAiMicroUsd))
  });
}

export function buildProRequiredPayload(feature: PlanFeature) {
  return {
    code: "PRO_PLAN_REQUIRED", requiredTier: "PRO", feature,
    message: "This feature needs BandDuder Pro for this band."
  } as const;
}

export type PlanUsage = Record<"managerCalls" | "captionCalls" | "totalTokens" | "outputTokens", number>;
export type BandPlan = {
  artistId: string;
  tier: PlanTier;
  planName: string;
  priceMonthlyUsd: number;
  billingStatus: "waitlist_beta" | "active" | "past_due" | "canceled";
  grandfathered: boolean;
  features: readonly PlanFeature[];
  limits: TierLimits;
  usage: { today: PlanUsage; month: PlanUsage };
};

export type BillingStatusResponse = Pick<BandPlan, "artistId" | "tier" | "billingStatus"> & {
  tiers: typeof PLAN_TIERS;
  stripeConfigured: boolean;
  portalAvailable: boolean;
  checkoutAvailable: boolean;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  statusMessage: string;
};
