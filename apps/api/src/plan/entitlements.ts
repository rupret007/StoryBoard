import { HttpException, HttpStatus, ServiceUnavailableException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import {
  buildProRequiredPayload, canUseFeature, getTierLimits, normalizePlanTier, type BandPlan, type PlanFeature
} from "@storyboard/shared";
import {
  bandLimitsSchema, bandQuotaOverridesSchema, managerDailyCallLimitSchema, managerDailyTokenLimitSchema,
  socialCaptionDailyCallLimitSchema
} from "../config/env.validation";
import type { PrismaService } from "../prisma/prisma.service";

type PlanReader = Pick<PrismaService["client"], "artistPlan">;

export async function readGrant(db: PlanReader, artistId: string) {
  let row;
  try {
    row = await db.artistPlan?.findUnique({ where: { artistId } });
  } catch (error) {
    // Only a missing table during rollout is equivalent to a legacy grant.
    if (!(error instanceof Object && "code" in error && error.code === "P2021")) {
      throw new ServiceUnavailableException("Could not verify the band plan.");
    }
  }
  // Re-evaluate the paid interval on every read, including deferred work.
  // Missing rows and manual pilot grants retain their existing rollout policy.
  const expired = Boolean(row?.stripeSubscriptionId &&
    (!row.currentPeriodEnd || row.currentPeriodEnd.getTime() <= Date.now()));
  const status = expired && row?.cancelAtPeriodEnd ? "canceled"
    : expired && row?.billingStatus === "active" ? "past_due" : row?.billingStatus;
  const billingStatus: BandPlan["billingStatus"] =
    status === "active" || status === "past_due" || status === "canceled" ? status : "waitlist_beta";
  const tier: BandPlan["tier"] = expired || status === "canceled" ? "FREE" : normalizePlanTier(row?.plan);
  const parsedPlanLimits = row?.limits ? bandLimitsSchema.safeParse(row.limits) : null;
  const planOverrides = parsedPlanLimits?.success ? parsedPlanLimits.data : {};
  return {
    tier,
    row,
    billingStatus,
    limits: getTierLimits(tier, row?.limits),
    planOverrides,
    grandfathered: !row || row.plan.trim().toLowerCase() === "pilot"
  };
}

export async function requireFeature(db: PlanReader, artistId: string, feature: PlanFeature) {
  const { tier } = await readGrant(db, artistId);
  if (!canUseFeature(tier, feature)) {
    throw new HttpException(buildProRequiredPayload(feature), HttpStatus.PAYMENT_REQUIRED);
  }
}

type Grant = Awaited<ReturnType<typeof readGrant>>;

export function dailyQuotas(grant: Grant, config: ConfigService, artistId: string) {
  const override = {
    ...grant.planOverrides,
    ...bandQuotaOverridesSchema.parse(config.get("AI_QUOTA_OVERRIDES"))[artistId]
  };
  const { limits, grandfathered } = grant;
  // Preserve existing operational defaults for bands without an explicit tier.
  const resolve = (configured: number, daily: number) => grandfathered ? configured : Math.min(configured, daily);
  return {
    get managerCalls() {
      return override.managerCalls ?? resolve(managerDailyCallLimitSchema.parse(config.get("MANAGER_DAILY_CALL_LIMIT")), limits.managerCalls.daily);
    },
    get captionCalls() {
      return override.captionCalls ?? resolve(socialCaptionDailyCallLimitSchema.parse(config.get("SOCIAL_CAPTION_DAILY_CALL_LIMIT")), limits.captionCalls.daily);
    },
    get totalTokens() {
      return override.managerTokens ?? resolve(managerDailyTokenLimitSchema.parse(config.get("MANAGER_DAILY_TOKEN_LIMIT")), limits.totalTokens.daily);
    }
  };
}
