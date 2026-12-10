import { z } from "zod";
import { bookingStages } from "@storyboard/shared";

const bookingStageValues = bookingStages;

const relatedVenueId = z.string().trim().min(1);
const targetDate = z.union([
  z.iso.date(),
  z.iso.datetime({ offset: true, local: true })
]);

/** Accepted fields for creating an opportunity. */
export const bookingOpportunityCreateSchema = z
  .object({
    title: z.string().trim().min(1),
    venueId: relatedVenueId.nullable().optional(),
    stage: z.enum(bookingStageValues).optional(),
    targetDate: targetDate.nullable().optional(),
    marketNotes: z.string().nullable().optional()
  })
  .strict();

/** Accepted fields for updating an opportunity. Unknown keys are rejected. */
export const bookingOpportunityPatchSchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    venueId: relatedVenueId.nullable().optional(),
    targetDate: targetDate.nullable().optional(),
    marketNotes: z.string().nullable().optional()
  })
  .strict();

export const bookingOpportunityStageSchema = z
  .object({
    stage: z.enum(bookingStageValues),
    expectedUpdatedAt: z.iso.datetime({ offset: true }),
    acknowledgeConflicts: z.boolean().optional()
  })
  .strict();

export type BookingOpportunityStageInput = z.infer<typeof bookingOpportunityStageSchema>;

export type BookingOpportunityCreateInput = z.infer<
  typeof bookingOpportunityCreateSchema
>;
export type BookingOpportunityPatchInput = z.infer<
  typeof bookingOpportunityPatchSchema
>;

export const bookedOpportunitySchema = z.object({
  date: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
  feeMinor: z.number().int().min(0).max(2_147_483_647).optional(),
  currency: z.string().regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).optional(),
  loadInTime: z.union([z.iso.time({ precision: -1 }), z.iso.datetime({ offset: true })]).optional(),
  acknowledgeConflicts: z.boolean().optional(),
  setLengthMinutes: z.number().int().positive().max(1440).optional(),
  notes: z.string().trim().max(5000).optional()
}).strict();

export type BookedOpportunityInput = z.infer<typeof bookedOpportunitySchema>;
