import { z } from "zod";
import { safeHttpUrl } from "../operator-href";

export const VENUE_IMPORT_MAX_ROWS = 500;

const text = (max: number) =>
  z.string().trim().min(1).max(max).refine((value) => !value.includes("\0"), "Remove null characters");
const url = safeHttpUrl.refine((value) => /^https?:\/\/\S+$/i.test(value) && !value.includes("\0"),
  "Use a full http(s) URL without spaces");

export const venueImportRowSchema = z.object({
  name: text(240),
  city: text(120),
  state: text(120).optional(),
  capacity: z.int().nonnegative().max(2_147_483_647).optional(),
  website: url.optional(),
  bookingEmail: z.string().trim().email().max(320).optional(),
  bookingUrl: url.optional(),
  contactName: text(240).optional(),
  contactKind: z.enum(["general", "promoter", "venue_staff"]).optional(),
  notes: text(4_000).optional()
}).strict().refine(
  (row) => !row.contactKind || !!(row.contactName || row.bookingEmail),
  { path: ["contactKind"], message: "Provide a contact name or booking email to set a contact kind" }
);

export const venueImportSchema = z.object({
  dryRun: z.boolean(),
  rows: z.array(z.unknown()).min(1).max(VENUE_IMPORT_MAX_ROWS)
}).strict();

export type VenueImportInput = z.infer<typeof venueImportSchema>;
export type VenueImportField = keyof z.infer<typeof venueImportRowSchema>;

export type VenueImportResult = {
  createCount: number;
  contactCount: number;
  rows: ({ status: "create" } | { status: "skip_duplicate" | "invalid"; reason: string })[];
};
