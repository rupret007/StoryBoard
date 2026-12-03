import { z } from "zod";

/** Per-band venue do-not-contact flag. Setting it needs a reason; clearing it is an owner decision. */
export const VENUE_DO_NOT_CONTACT_REASON_MAX = 300;

export const venueDoNotContactSchema = z
  .object({
    doNotContact: z.boolean(),
    reason: z.string().trim().max(VENUE_DO_NOT_CONTACT_REASON_MAX).nullable().optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.doNotContact && !value.reason) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why this venue should not be contacted." });
    }
  });

export type VenueDoNotContactInput = z.infer<typeof venueDoNotContactSchema>;

/** One refusal sentence for every outbound path that meets a do-not-contact venue. */
export function venueDoNotContactRefusal(names: readonly string[], outcome: "Nothing was prepared." | "Nothing was sent.") {
  const unique = [...new Set(names.map((name) => name.trim() || "This venue"))].sort((a, b) => a.localeCompare(b));
  const subject = unique.length ? unique.join(", ") : "This venue";
  return `${subject} ${unique.length > 1 ? "are" : "is"} marked do not contact. ${outcome}`;
}
