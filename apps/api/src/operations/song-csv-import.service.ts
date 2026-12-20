import { randomUUID } from "node:crypto";
import { ConflictException, Injectable } from "@nestjs/common";
import {
  songImportRowSchema,
  type CsvImportEnvelope,
  type CsvImportResult,
  type SongImportRow
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { csvImportConflictMessage, csvImportPlanHash, normalizeImportKey } from "../common/csv-import";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class SongCsvImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  async importRows(artistId: string, input: CsvImportEnvelope, operator: RequestOperator): Promise<CsvImportResult> {
    const run = async (db: Prisma.TransactionClient): Promise<CsvImportResult> => {
      const existing = new Set((await db.song.findMany({
        where: { artistId },
        select: { title: true }
      })).map((song) => normalizeImportKey(song.title)));
      const seen = new Set<string>();
      const plan = (input.rows ?? []).map((value) => {
        const parsed = songImportRowSchema.safeParse(value);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const field = issue?.path.join(".");
          return {
            status: "invalid" as const,
            reason: issue ? [field, issue.message].filter(Boolean).join(": ") : "Invalid song row"
          };
        }
        const row = parsed.data;
        const key = normalizeImportKey(row.title);
        if (existing.has(key)) return { status: "skip_duplicate" as const, reason: "Already in this band's songs" };
        if (seen.has(key)) return { status: "skip_duplicate" as const, reason: "Matches an earlier row in this CSV" };
        seen.add(key);
        return { status: "create" as const, row };
      });

      const planHash = csvImportPlanHash(artistId, plan);
      if (!input.dryRun && input.expectedPlanHash !== planHash) {
        throw new ConflictException(csvImportConflictMessage);
      }
      const creates = plan.filter((row): row is { status: "create"; row: SongImportRow } => row.status === "create");
      if (!input.dryRun && creates.length) {
        await db.song.createMany({
          data: creates.map(({ row }) => ({
            id: randomUUID(),
            artistId,
            title: row.title,
            durationSeconds: row.durationSeconds ?? null,
            musicalKey: row.musicalKey ?? null,
            bpm: row.bpm ?? null,
            leadVocalist: row.leadVocalist ?? null,
            genre: row.genre ?? null,
            notes: row.notes ?? null,
            lyrics: row.lyrics?.trim() ? row.lyrics.trim() : null,
            sourceKey: null
          }))
        });
        await this.audit.log({
          artistId,
          aggregateType: "Artist",
          aggregateId: artistId,
          action: "songs.imported",
          actorLabel: operator.email,
          actorOperatorId: operator.id,
          metadata: { songCount: creates.length }
        }, db);
      }
      return {
        planHash,
        createCount: creates.length,
        rows: plan.map((row) => row.status === "create" ? { status: "create" as const } : row)
      };
    };

    if (input.dryRun) return run(this.prisma.client);
    try {
      return await this.prisma.client.$transaction(run, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2034") {
        throw new ConflictException(csvImportConflictMessage);
      }
      throw error;
    }
  }
}
