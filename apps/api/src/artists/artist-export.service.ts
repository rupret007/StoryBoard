import { Injectable } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { csvTable } from "../common/csv";
import { zipStore } from "../common/zip-store";
import { PrismaService } from "../prisma/prisma.service";
import {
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

    for (const model of ARTIST_EXPORT_TABLES) {
      const delegate = db[artistExportDelegate(model)];
      if (!delegate?.findMany) throw new Error(`Export table ${model} is unavailable`);
      const rows = await delegate.findMany({ where: { artistId } });
      const scoped = rows.filter((row) => row.artistId === artistId);
      counts[model] = scoped.length;
      files.push({ name: `${model}.csv`, data: Buffer.from(tableCsv(scoped), "utf8") });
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
