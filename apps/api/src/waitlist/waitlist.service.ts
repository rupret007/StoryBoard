import { BadRequestException, Injectable } from "@nestjs/common";
import { createHash, randomBytes } from "crypto";
import { z } from "zod";
import { FixedWindowRateLimiter } from "../common/fixed-window-rate-limiter";
import { PrismaService } from "../prisma/prisma.service";

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  source: z.string().max(100).optional(),
  utmSource: z.string().max(200).optional(),
  utmMedium: z.string().max(200).optional(),
  utmCampaign: z.string().max(200).optional(),
  website: z.string().optional(),
  renderedAt: z.number().optional()
});

const answersSchema = z.object({
  answerToken: z.string().min(1).max(100),
  bandName: z.string().max(300).optional(),
  bandType: z.enum(["original", "cover", "tribute", "solo-duo", "booking-manager", "other"]).optional(),
  biggestPain: z.enum([
    "getting_venues_to_reply",
    "keeping_track_of_followups",
    "show_day_details",
    "scheduling_rehearsals_members",
    "social_media_posts",
    "tracking_money_from_shows",
    "too_many_apps_spreadsheets"
  ]).optional(),
  booksShows: z.enum(["yes", "sometimes", "no"]).optional(),
  paysForTools: z.enum(["yes", "no", "mix"]).optional(),
  interviewOptIn: z.boolean().optional()
});

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class WaitlistService {
  private readonly globalLimiter = new FixedWindowRateLimiter({
    limit: 30,
    windowMs: 60_000,
    maxKeys: 1
  });

  constructor(private readonly prisma: PrismaService) {}

  async signup(body: Record<string, unknown>): Promise<{ ok: true; answerToken: string }> {
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException("Invalid signup data");
    }
    const { email, source, utmSource, utmMedium, utmCampaign, website, renderedAt } = parsed.data;

    if (website) {
      return { ok: true, answerToken: randomBytes(32).toString("base64url") };
    }

    if (typeof renderedAt === "number") {
      const elapsed = Date.now() - renderedAt;
      if (elapsed < 2_000) {
        throw new BadRequestException("Please take a moment before submitting");
      }
    }

    if (!this.globalLimiter.allow("global")) {
      throw new BadRequestException("Too many signups right now. Try again shortly.");
    }

    const existing = await this.prisma.client.waitlistSignup.findUnique({
      where: { email }
    });

    if (existing) {
      return { ok: true, answerToken: randomBytes(32).toString("base64url") };
    }

    const answerToken = randomBytes(32).toString("base64url");
    const answerTokenHash = hashToken(answerToken);

    await this.prisma.client.waitlistSignup.create({
      data: {
        email,
        answerTokenHash,
        source: source ?? null,
        utmSource: utmSource ?? null,
        utmMedium: utmMedium ?? null,
        utmCampaign: utmCampaign ?? null
      }
    });

    return { ok: true, answerToken };
  }

  async submitAnswers(body: Record<string, unknown>): Promise<void> {
    const parsed = answersSchema.safeParse(body);
    if (!parsed.success) return;

    const { answerToken, bandName, bandType, biggestPain, booksShows, paysForTools, interviewOptIn } = parsed.data;
    const tokenHash = hashToken(answerToken);

    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1_000);

    const signup = await this.prisma.client.waitlistSignup.findFirst({
      where: {
        answerTokenHash: tokenHash,
        createdAt: { gte: twentyFourHoursAgo }
      }
    });

    if (!signup || signup.bandType !== null) return;

    await this.prisma.client.waitlistSignup.update({
      where: { id: signup.id },
      data: {
        bandName: bandName ?? null,
        bandType: bandType ?? null,
        biggestPain: biggestPain ?? null,
        booksShows: booksShows ?? null,
        paysForTools: paysForTools ?? null,
        interviewOptIn: interviewOptIn ?? false
      }
    });
  }

  async listSignups() {
    const signups = await this.prisma.client.waitlistSignup.findMany({
      orderBy: { createdAt: "desc" }
    });
    const totals = {
      total: signups.length,
      byBandType: this.countBy(signups, "bandType"),
      byBiggestPain: this.countBy(signups, "biggestPain"),
      bySource: this.countBy(signups, "source"),
      interviewOptIns: signups.filter((s) => s.interviewOptIn).length
    };
    return { totals, signups };
  }

  async exportCsv(): Promise<string> {
    const signups = await this.prisma.client.waitlistSignup.findMany({
      orderBy: { createdAt: "desc" }
    });
    const headers = [
      "email", "bandName", "bandType", "biggestPain", "booksShows",
      "paysForTools", "interviewOptIn", "source", "utmSource", "utmMedium",
      "utmCampaign", "status", "createdAt"
    ];
    const rows = signups.map((s) =>
      headers.map((h) => {
        const value = s[h as keyof typeof s];
        if (value === null || value === undefined) return "";
        if (value instanceof Date) return value.toISOString();
        const str = String(value);
        return str.includes(",") || str.includes('"') || str.includes("\n")
          ? `"${str.replace(/"/g, '""')}"`
          : str;
      }).join(",")
    );
    return [headers.join(","), ...rows].join("\n");
  }

  private countBy(items: Array<Record<string, unknown>>, field: string): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const item of items) {
      const value = item[field];
      if (typeof value === "string" && value) {
        counts[value] = (counts[value] ?? 0) + 1;
      }
    }
    return counts;
  }
}
