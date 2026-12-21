import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  BAND_ROUTINE_COMPILE_DAILY_CAP, BAND_ROUTINE_GRAMMAR_VERSION, bandDay, compileBandRoutineText,
  matchRoutineCampaigns, type bandRoutineCompileSchema
} from "@storyboard/shared";
import type { z } from "zod";
import type { Prisma } from "../generated/prisma/client";
import { readGrant } from "../plan/entitlements";
import { PrismaService } from "../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { presentRoutine, lockRoutineWriter, routineEvidenceHash } from "./routine-support";

type CompileInput = z.infer<typeof bandRoutineCompileSchema>;

@Injectable()
export class RoutineCompilerService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(artistId: string) {
    const rows = await this.prisma.client.bandRoutine.findMany({
      where: { artistId },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: 20,
      include: { campaign: { select: { id: true, name: true, artistId: true } } }
    });
    return rows
      .filter((row) => !row.campaign || row.campaign.artistId === artistId)
      .map((row) => presentRoutine(row));
  }

  async get(artistId: string, id: string) {
    const row = await this.prisma.client.bandRoutine.findFirst({
      where: { id, artistId },
      include: { campaign: { select: { id: true, name: true, artistId: true } } }
    });
    if (!row || (row.campaign && row.campaign.artistId !== artistId)) {
      throw new NotFoundException("Routine not found.");
    }
    return presentRoutine(row);
  }

  async compile(artistId: string, actorOperatorId: string, input: CompileInput, clock?: Date) {
    return this.prisma.client.$transaction(async (tx) => {
      await lockRoutineWriter(tx, artistId, actorOperatorId);
      const now = clock ?? new Date();
      const grant = await readGrant(tx, artistId);
      const settings = await this.loadBandClock(artistId, tx);
      const parsed = compileBandRoutineText({
        text: input.text,
        timeZone: settings.timeZone,
        now,
        dailyCap: Math.min(settings.dailyCap, grant.limits.managerCalls.daily)
      });
      if (parsed.status === "rejected") throw new BadRequestException(parsed.message);
      if (parsed.status === "unsupported") throw new BadRequestException(parsed.message);
      if (parsed.status === "needs_clarification") {
        return { status: "needs_clarification" as const, clarification: parsed.clarification, activationAvailable: false };
      }

      // Use all necessary terms before limiting candidates. Alias markets share one set.
      const words = parsed.rule.market.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const aliases = ["okc", "oklahoma city", "oklahoma city ok"].includes(words.join(" "));
      const terms = aliases ? ["okc", "oklahoma"] : [words[0]!];
      const contains = (word: string) => ({ name: { contains: word, mode: "insensitive" as const } });
      const campaigns = await tx.bookingCampaign.findMany({
        where: { artistId, OR: terms.map(contains), AND: aliases ? [] : words.slice(1).map(contains) },
        select: { id: true, name: true, artistId: true },
        take: 101,
        orderBy: [{ name: "asc" }, { id: "asc" }]
      });
      // A crowded substring search must not hide a later whole-market match.
      const market = words.join(" ");
      const exact = aliases ? "(okc|oklahoma city)" : market;
      const candidates = campaigns.length <= 100 ? campaigns : await tx.$queryRaw<typeof campaigns>`
        SELECT id, name, "artistId" FROM "BookingCampaign"
        WHERE "artistId" = ${artistId}
          AND regexp_replace(lower(name), '[^[:alnum:]]+', ' ', 'g') ~ ${"(^| )" + exact + "( |$)"}
        ORDER BY name, id LIMIT 101`;
      const inBand = candidates.filter((campaign) => campaign.artistId === artistId);
      let campaign = null as { id: string; name: string } | null;
      if (input.clarification?.campaignId) {
        const chosen = inBand.find((row) => row.id === input.clarification?.campaignId);
        if (!chosen || matchRoutineCampaigns(parsed.rule.market, [chosen]).status !== "matched") throw new NotFoundException("Campaign not found.");
        campaign = { id: chosen.id, name: chosen.name };
      } else {
        const matched = matchRoutineCampaigns(parsed.rule.market, inBand);
        if (inBand.length > 100) {
          return {
            status: "needs_clarification" as const,
            clarification: {
              kind: "campaign" as const,
              question: "More campaigns may match. Pick a listed match or use a more specific name.",
              options: inBand.filter(row => matchRoutineCampaigns(parsed.rule.market, [row]).status === "matched")
                .slice(0, 20).map(({ id, name }) => ({ id, name }))
            }, activationAvailable: false
          };
        }
        if (matched.status === "ambiguous") {
          return {
            status: "needs_clarification" as const,
            clarification: {
              kind: "campaign" as const,
              question: "Which campaign should this routine check?",
              options: matched.matches.map((row) => ({ id: row.id, name: row.name }))
            },
            activationAvailable: false
          };
        }
        if (matched.status === "none") {
          return {
            status: "needs_clarification" as const,
            clarification: {
              kind: "campaign" as const,
              question: "No campaign matches that market. Name the campaign to check.",
              options: []
            },
            activationAvailable: false
          };
        }
        campaign = matched.campaign;
      }

      const day = bandDay(now, settings.timeZone);
      const usage = await tx.bandRoutineDailyUsage.findUnique({ where: { artistId_day: { artistId, day } } });
      if ((usage?.compileCount ?? 0) >= BAND_ROUTINE_COMPILE_DAILY_CAP) {
        throw new BadRequestException("This band already compiled the daily routine limit.");
      }
      const evidenceHash = routineEvidenceHash({
        artistId, campaignId: campaign!.id, rule: parsed.rule, grammar: BAND_ROUTINE_GRAMMAR_VERSION
      });
      const saved = await tx.bandRoutine.create({
        data: {
          artistId,
          version: 1,
          status: "preview",
          sourceText: input.text.trim(),
          grammarVersion: BAND_ROUTINE_GRAMMAR_VERSION,
          ruleJson: parsed.rule as Prisma.InputJsonValue,
          campaignId: campaign!.id,
          campaignArtistId: artistId,
          timeZone: parsed.rule.timeZone,
          weekday: parsed.rule.weekday,
          hour: parsed.rule.hour,
          minute: parsed.rule.minute,
          dailyCap: parsed.rule.dailyCap,
          stopConditions: parsed.rule.stopConditions as Prisma.InputJsonValue,
          nextOccurrenceAt: new Date(parsed.rule.nextOccurrence.instant),
          evidenceHash,
          createdByOperatorId: actorOperatorId
        }
      });
      await tx.bandRoutineDailyUsage.upsert({
        where: { artistId_day: { artistId, day } },
        create: { artistId, day, compileCount: 1, trialCount: 0 },
        update: { compileCount: { increment: 1 } }
      });
      await this.audit.log({
        artistId, actorOperatorId, aggregateType: "BandRoutine", aggregateId: saved.id,
        action: "band_routine.compiled",
        metadata: { version: 1, campaignBound: true, activationAvailable: false }
      }, tx);
      return { ...presentRoutine({ ...saved, campaign }, now), status: "preview" as const };
    });
  }

  private async loadBandClock(artistId: string, tx: Prisma.TransactionClient) {
    const [automation, manager] = await Promise.all([
      tx.bandAutomationSettings.findUnique({ where: { artistId } }),
      tx.managerSettings.findUnique({ where: { artistId } })
    ]);
    return {
      timeZone: automation?.timeZone ?? manager?.timezone ?? "America/Chicago",
      dailyCap: automation?.bookingEmailDailyCap ?? 10
    };
  }
}
