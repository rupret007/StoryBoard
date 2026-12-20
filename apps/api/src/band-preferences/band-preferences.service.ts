import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { BAND_RULE_LIMIT, bandPreferencesSchema, defaultBandPreferences, type bandPreferencesPatchSchema } from "@storyboard/shared";
import type { z } from "zod";
import type { Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

type VoiceDb = Pick<Prisma.TransactionClient, "bandVoicePreferences" | "bandMemoryRule">;

export async function loadBandVoiceContext(db: VoiceDb, artistId: string, includeDisabled = false) {
  // Older test doubles and partial clients may not expose the new tables; treat that as "nothing saved".
  if (!db.bandVoicePreferences || !db.bandMemoryRule) return { preferences: defaultBandPreferences, memoryRules: [] };
  const [row, memoryRules] = await Promise.all([
    db.bandVoicePreferences.findUnique({ where: { artistId } }),
    db.bandMemoryRule.findMany({
      where: includeDisabled ? { artistId } : { artistId, enabled: true },
      select: { id: true, text: true, enabled: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    })
  ]);
  return { preferences: row ? bandPreferencesSchema.strip().parse(row) : defaultBandPreferences, memoryRules };
}

@Injectable()
export class BandPreferencesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async get(artistId: string, canEdit: boolean) {
    return { ...await loadBandVoiceContext(this.prisma.client, artistId, true), canEdit };
  }

  save(artistId: string, actorOperatorId: string, input: z.infer<typeof bandPreferencesPatchSchema>) {
    return this.prisma.client.$transaction(async tx => {
      const patch = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
      const saved = await tx.bandVoicePreferences.upsert({ where: { artistId }, create: { artistId, ...patch }, update: patch });
      await this.audit.log({ artistId, actorOperatorId, aggregateType: "Artist", aggregateId: artistId,
        action: "band_preferences.saved", metadata: { fields: Object.keys(patch) } }, tx);
      return bandPreferencesSchema.strip().parse(saved);
    });
  }

  add(artistId: string, actorOperatorId: string, input: { text: string; enabled?: boolean | undefined }) {
    return this.prisma.client.$transaction(async tx => {
      // Serialize creates for this band so simultaneous requests cannot exceed the cap.
      await tx.$queryRaw`SELECT id FROM "Artist" WHERE id = ${artistId} FOR UPDATE`;
      if (await tx.bandMemoryRule.count({ where: { artistId } }) >= BAND_RULE_LIMIT) {
        throw new BadRequestException("Remove a rule before adding another. The limit is 50.");
      }
      const rule = await tx.bandMemoryRule.create({ data: {
        artistId, createdByOperatorId: actorOperatorId, text: input.text, enabled: input.enabled ?? true
      } });
      await this.auditRule(tx, artistId, actorOperatorId, rule.id, "created");
      return rule;
    });
  }

  change(artistId: string, actorOperatorId: string, id: string, patch: { text?: string | undefined; enabled?: boolean | undefined } | null) {
    return this.prisma.client.$transaction(async tx => {
      const where = { artistId, id };
      const result = patch ? await tx.bandMemoryRule.updateMany({ where, data: {
        ...(patch.text !== undefined && { text: patch.text }), ...(patch.enabled !== undefined && { enabled: patch.enabled })
      } }) : await tx.bandMemoryRule.deleteMany({ where });
      if (!result.count) throw new NotFoundException("Rule not found.");
      await this.auditRule(tx, artistId, actorOperatorId, id, patch ? "updated" : "deleted");
      return { id };
    });
  }

  private auditRule(tx: Prisma.TransactionClient, artistId: string, actorOperatorId: string, aggregateId: string, action: string) {
    return this.audit.log({ artistId, actorOperatorId, aggregateId, aggregateType: "BandMemoryRule",
      action: `band_memory.${action}`, metadata: {} }, tx);
  }
}
