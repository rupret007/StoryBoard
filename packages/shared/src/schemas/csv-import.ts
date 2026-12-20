import { z } from "zod";

export const CSV_IMPORT_MAX_ROWS = 500;
export const CSV_IMPORT_MAX_BYTES = 1_048_576;

const text = (max: number) =>
  z.string().trim().min(1).max(max).refine((value) => !value.includes("\0"), "Remove null characters");

export const csvImportEnvelopeSchema = z.discriminatedUnion("dryRun", [
  z.strictObject({
    dryRun: z.literal(true),
    csv: z.string().min(1).max(CSV_IMPORT_MAX_BYTES).optional(),
    rows: z.array(z.unknown()).min(1).max(CSV_IMPORT_MAX_ROWS).optional()
  }).refine((value) => Boolean(value.csv) !== Boolean(value.rows), "Send either csv or rows"),
  z.strictObject({
    dryRun: z.literal(false),
    csv: z.string().min(1).max(CSV_IMPORT_MAX_BYTES).optional(),
    rows: z.array(z.unknown()).min(1).max(CSV_IMPORT_MAX_ROWS).optional(),
    expectedPlanHash: z.string().regex(/^[a-f0-9]{64}$/)
  }).refine((value) => Boolean(value.csv) !== Boolean(value.rows), "Send either csv or rows")
]);

export type CsvImportEnvelope = z.infer<typeof csvImportEnvelopeSchema>;

const contactKind = z.enum(["general", "promoter", "venue_staff"]);

export const contactImportRowSchema = z.object({
  fullName: text(240),
  email: z.string().trim().email().max(320).optional(),
  phone: text(40).optional(),
  role: text(120).optional(),
  contactKind: contactKind.optional(),
  notes: text(4_000).optional(),
  venueName: text(240).optional(),
  venueCity: text(120).optional()
}).strict().refine(
  (row) => Boolean(row.venueName) === Boolean(row.venueCity),
  { path: ["venueCity"], message: "Provide both venue name and venue city, or leave both blank" }
);

export const songImportRowSchema = z.object({
  title: text(240),
  durationSeconds: z.int().positive().max(7200).optional(),
  musicalKey: text(30).optional(),
  bpm: z.int().min(20).max(400).optional(),
  leadVocalist: text(160).optional(),
  genre: text(100).optional(),
  notes: text(2_000).optional(),
  lyrics: z.string().max(20_000).optional()
}).strict();

export type ContactImportRow = z.infer<typeof contactImportRowSchema>;
export type SongImportRow = z.infer<typeof songImportRowSchema>;

export type CsvImportPlanRow =
  | { status: "create" }
  | { status: "skip_duplicate" | "invalid"; reason: string };

export type CsvImportResult = {
  planHash: string;
  createCount: number;
  rows: CsvImportPlanRow[];
};
