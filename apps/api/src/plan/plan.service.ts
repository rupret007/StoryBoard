import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PLAN_TIERS, type BandPlan, type PlanFeature, type PlanUsage } from "@storyboard/shared";
import { PrismaService } from "../prisma/prisma.service";
import { dailyQuotas, readGrant, requireFeature } from "./entitlements";

function emptyUsage(): PlanUsage {
  return { managerCalls: 0, captionCalls: 0, totalTokens: 0, outputTokens: 0 };
}

@Injectable()
export class PlanService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  assertFeatureEnabled(artistId: string, feature: PlanFeature) {
    return requireFeature(this.prisma.client, artistId, feature);
  }

  async getBandPlan(artistId: string): Promise<BandPlan> {
    const grant = await readGrant(this.prisma.client, artistId);
    const { tier, grandfathered, limits } = grant;
    const plan = PLAN_TIERS[tier];
    const daily = dailyQuotas(grant, this.config, artistId);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const start = new Date(today);
    start.setUTCDate(1);
    // One bounded read gives both windows the same snapshot, including today's calls.
    const rows = await this.prisma.client.artistAiUsageDaily.findMany({
      where: { artistId, day: { gte: start, lte: today } },
      select: { day: true, feature: true, calls: true, inputTokens: true, outputTokens: true }
    });
    const usage = { today: emptyUsage(), month: emptyUsage() };
    for (const row of rows) {
      const windows = row.day.getTime() === today.getTime() ? [usage.today, usage.month] : [usage.month];
      for (const counts of windows) {
        if (row.feature === "manager") counts.managerCalls += row.calls;
        if (row.feature === "social_caption") counts.captionCalls += row.calls;
        counts.totalTokens += row.inputTokens + row.outputTokens;
        counts.outputTokens += row.outputTokens;
      }
    }
    return {
      artistId, tier, planName: plan.name, priceMonthlyUsd: plan.monthlyPriceCents / 100,
      billingStatus: grant.billingStatus, grandfathered, features: plan.features, usage,
      limits: {
        ...limits,
        managerCalls: { ...limits.managerCalls, daily: daily.managerCalls },
        captionCalls: { ...limits.captionCalls, daily: daily.captionCalls },
        totalTokens: { ...limits.totalTokens, daily: daily.totalTokens }
      }
    };
  }
}
