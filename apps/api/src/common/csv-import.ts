import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { CSV_IMPORT_MAX_BYTES, CSV_IMPORT_MAX_ROWS } from "@storyboard/shared";
import { csvColumnIndex, csvObjects } from "./csv";

export const csvImportConflictMessage = "The import plan changed. Preview the CSV again.";

export function normalizeImportKey(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function csvImportPlanHash(artistId: string, plan: unknown): string {
  return createHash("sha256").update(JSON.stringify([artistId, plan])).digest("hex");
}

export function assertCsvSize(csv: string) {
  if (csv.length > CSV_IMPORT_MAX_BYTES || Buffer.byteLength(csv, "utf8") > CSV_IMPORT_MAX_BYTES) {
    throw new BadRequestException("Split this CSV into smaller files. The request limit is 1 MB.");
  }
}

export function mappedCsvRows(
  csv: string,
  columns: ReadonlyArray<{ field: string; aliases: readonly string[]; required?: boolean; numeric?: boolean }>
): Record<string, string | number>[] {
  assertCsvSize(csv);
  let parsed: ReturnType<typeof csvObjects>;
  try {
    parsed = csvObjects(csv);
  } catch (error) {
    throw new BadRequestException(error instanceof Error ? error.message : "Could not parse this CSV.");
  }
  if (!parsed.rows.length) throw new BadRequestException("Include a header row and at least one data row.");
  if (parsed.rows.length > CSV_IMPORT_MAX_ROWS) {
    throw new BadRequestException(`Use at most ${CSV_IMPORT_MAX_ROWS} rows per import.`);
  }
  const indexes = columns.map((column) => ({
    ...column,
    index: csvColumnIndex(parsed.headers, column.aliases)
  }));
  const missing = indexes.filter((column) => column.required && column.index < 0).map((column) => column.field);
  if (missing.length) {
    throw new BadRequestException(`Missing required CSV columns: ${missing.join(", ")}.`);
  }
  return parsed.rows.map((row) => {
    const values = parsed.headers;
    return Object.fromEntries(indexes.flatMap(({ field, index, numeric }): Array<[string, string | number]> => {
      if (index < 0) return [];
      const value = (row[values[index]!] ?? "").trim();
      if (!value) return [];
      if (numeric && /^\d+$/.test(value)) return [[field, Number(value)]];
      return [[field, value]];
    }));
  });
}

export const venueCsvColumns = [
  { field: "name", aliases: ["name", "venuename", "venue", "room", "locationname"], required: true },
  { field: "city", aliases: ["city", "venuecity", "town"], required: true },
  { field: "state", aliases: ["state", "region", "province", "stateprovince"] },
  { field: "capacity", aliases: ["capacity", "venuecapacity", "roomcapacity"], numeric: true },
  { field: "website", aliases: ["website", "websiteurl", "venuewebsite", "web"] },
  { field: "bookingEmail", aliases: ["bookingemail", "contactemail", "email"] },
  { field: "bookingUrl", aliases: ["bookingurl", "bookinglink", "applyurl", "applicationurl"] },
  { field: "contactName", aliases: ["contactname", "bookingcontact", "contact", "fullname"] },
  { field: "contactKind", aliases: ["contactkind", "contacttype"] },
  { field: "notes", aliases: ["notes", "venuenotes", "comments"] }
] as const;

export const contactCsvColumns = [
  { field: "fullName", aliases: ["fullname", "name", "contact", "contactname"], required: true },
  { field: "email", aliases: ["email", "contactemail"] },
  { field: "phone", aliases: ["phone", "telephone", "mobile"] },
  { field: "role", aliases: ["role", "title"] },
  { field: "contactKind", aliases: ["contactkind", "contacttype", "kind"] },
  { field: "notes", aliases: ["notes", "comments"] },
  { field: "venueName", aliases: ["venuename", "venue"] },
  { field: "venueCity", aliases: ["venuecity", "city"] }
] as const;

export const songCsvColumns = [
  { field: "title", aliases: ["title", "song", "songtitle", "name"], required: true },
  { field: "durationSeconds", aliases: ["durationseconds", "duration", "seconds"], numeric: true },
  { field: "musicalKey", aliases: ["musicalkey", "key"] },
  { field: "bpm", aliases: ["bpm", "tempo"], numeric: true },
  { field: "leadVocalist", aliases: ["leadvocalist", "vocalist", "singer"] },
  { field: "genre", aliases: ["genre"] },
  { field: "notes", aliases: ["notes", "comments"] },
  { field: "lyrics", aliases: ["lyrics"] }
] as const;

export function expandCsvImportBody(
  body: unknown,
  columns: ReadonlyArray<{ field: string; aliases: readonly string[]; required?: boolean; numeric?: boolean }>
) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const input = body as Record<string, unknown>;
  if (typeof input.csv !== "string") return body;
  const { csv, ...rest } = input;
  return { ...rest, rows: mappedCsvRows(csv, columns) };
}
