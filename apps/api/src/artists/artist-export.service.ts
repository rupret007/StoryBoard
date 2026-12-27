import { Injectable } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { csvTable } from "../common/csv";
import { zipStore } from "../common/zip-store";
import { PrismaService } from "../prisma/prisma.service";
import {
  ARTIST_EXPORT_CHILD_TABLES,
  ARTIST_EXPORT_REDACTED_FIELDS,
  ARTIST_EXPORT_TABLES,
  artistExportDelegate
} from "./artist-export-tables";

type ExportClient = {
  artist: { findUnique: (args: unknown) => Promise<Record<string, unknown> | null> };
} & Record<string, { findMany: (args: unknown) => Promise<Record<string, unknown>[]> }>;

function cellValue(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return JSON.stringify(value);
}

function tableCsv(rows: Record<string, unknown>[]): string {
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))].sort();
  if (!headers.length) return csvTable(["artistId"], []);
  return csvTable(headers, rows.map((row) => headers.map((header) => {
    if (ARTIST_EXPORT_REDACTED_FIELDS.has(header)) return row[header] == null ? null : "[redacted]";
    return cellValue(row[header]);
  })));
}

@Injectable()
export class ArtistExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  async exportZip(artistId: string, operator: RequestOperator): Promise<Buffer> {
    const db = this.prisma.client as unknown as ExportClient;
    const artist = await db.artist.findUnique({ where: { id: artistId } });
    if (!artist) throw new Error("Band not found");

    const files = [{
      name: "Artist.csv",
      data: Buffer.from(tableCsv([artist]), "utf8")
    }];
    const counts: Record<string, number> = { Artist: 1 };
    const rowsByModel: Record<string, Record<string, unknown>[]> = {};

    for (const model of ARTIST_EXPORT_TABLES) {
      const delegate = db[artistExportDelegate(model)];
      if (!delegate?.findMany) throw new Error(`Export table ${model} is unavailable`);
      const rows = await delegate.findMany({ where: { artistId } });
      const scoped = rows.filter((row) => row.artistId === artistId);
      counts[model] = scoped.length;
      rowsByModel[model] = scoped;
      files.push({ name: `${model}.csv`, data: Buffer.from(tableCsv(scoped), "utf8") });
    }

    const namesById = (model: string, field: string) =>
      new Map((rowsByModel[model] ?? []).map((row) => [String(row.id), row[field] == null ? null : String(row[field])]));
    const songTitles = namesById("Song", "title");
    const memberNames = namesById("BandMember", "name");

    for (const child of ARTIST_EXPORT_CHILD_TABLES) {
      const parentIds = new Set((rowsByModel[child.parent] ?? []).map((row) => String(row.id)));
      let rows: Record<string, unknown>[] = [];
      if (parentIds.size) {
        const delegate = db[artistExportDelegate(child.model)];
        if (!delegate?.findMany) throw new Error(`Export table ${child.model} is unavailable`);
        rows = await delegate.findMany({
          where: { [child.foreignKey]: { in: [...parentIds] } },
          orderBy: child.orderBy
        });
      }
      const scoped = rows
        .filter((row) => parentIds.has(String(row[child.foreignKey])))
        .sort((a, b) => {
          // Keep the band's own order even if the database returns rows unsorted.
          for (const field of child.orderBy.flatMap((entry) => Object.keys(entry))) {
            const left = a[field];
            const right = b[field];
            if (left === right) continue;
            return String(left).localeCompare(String(right), undefined, { numeric: true });
          }
          return 0;
        })
        .map((row) => {
          if (child.model === "SetlistItem") return { ...row, songTitle: songTitles.get(String(row.songId)) ?? null };
          if (child.model === "EventParticipant") return { ...row, bandMemberName: memberNames.get(String(row.bandMemberId)) ?? null };
          return row;
        });
      counts[child.model] = scoped.length;
      files.push({ name: `${child.model}.csv`, data: Buffer.from(tableCsv(scoped), "utf8") });
    }

    await this.audit.log({
      artistId,
      aggregateType: "Artist",
      aggregateId: artistId,
      action: "artist.exported",
      actorLabel: operator.email,
      actorOperatorId: operator.id,
      metadata: { tables: Object.keys(counts).length, counts }
    });

    return zipStore(files);
  }
}
