import { z } from "zod";

/** Per-band venue relationship: how warm the room is, who our person is, and what happened there. */
export const VENUE_RELATIONSHIP_TIERS = ["new", "warm", "regular", "cold"] as const;
export type VenueRelationshipTier = (typeof VENUE_RELATIONSHIP_TIERS)[number];
export const VENUE_RELATIONSHIP_TIER_LABELS: Record<VenueRelationshipTier, string> = {
  new: "New to us", warm: "Warm", regular: "Regular room", cold: "Gone cold"
};

export const VENUE_TOUCH_KINDS = ["note", "call", "in_person", "show_outcome"] as const;
export type VenueTouchKind = (typeof VENUE_TOUCH_KINDS)[number];
export const VENUE_TOUCH_KIND_LABELS: Record<VenueTouchKind, string> = {
  note: "Note", call: "Call", in_person: "In person", show_outcome: "How the show went"
};

export const VENUE_REBOOK_ANSWERS = ["yes", "maybe", "no"] as const;
export type VenueRebookAnswer = (typeof VENUE_REBOOK_ANSWERS)[number];

export const venueRelationshipPatchSchema = z
  .object({
    tier: z.enum(VENUE_RELATIONSHIP_TIERS).nullable().optional(),
    primaryContactId: z.string().trim().min(1).nullable().optional()
  })
  .strict()
  .refine((value) => value.tier !== undefined || value.primaryContactId !== undefined, { message: "Change the tier or our person." });

export type VenueRelationshipPatch = z.infer<typeof venueRelationshipPatchSchema>;

export const venueTouchCreateSchema = z
  .object({
    kind: z.enum(VENUE_TOUCH_KINDS),
    occurredOn: z.iso.date(),
    summary: z.string().trim().min(1).max(500),
    eventId: z.string().trim().min(1).optional(),
    paidAsAgreed: z.boolean().nullable().optional(),
    wouldRebook: z.enum(VENUE_REBOOK_ANSWERS).nullable().optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === "show_outcome") {
      if (!value.eventId) ctx.addIssue({ code: "custom", path: ["eventId"], message: "Choose the show this is about." });
      if (!value.wouldRebook) ctx.addIssue({ code: "custom", path: ["wouldRebook"], message: "Say whether you would play there again." });
    } else if (value.eventId !== undefined || value.paidAsAgreed != null || value.wouldRebook != null) {
      ctx.addIssue({ code: "custom", path: ["kind"], message: "Show details belong on a show outcome." });
    }
  });

export type VenueTouchCreateInput = z.infer<typeof venueTouchCreateSchema>;

export type VenueOutcomeFact = { paidAsAgreed: boolean | null; wouldRebook: string | null; occurredOn: string };

/** Shows played, how often the band was paid as agreed, and the latest rebook answer. */
export function venueOutcomeSummary(showsPlayed: number, outcomes: readonly VenueOutcomeFact[]) {
  const latest = [...outcomes].sort((a, b) => b.occurredOn.localeCompare(a.occurredOn))[0] ?? null;
  return {
    showsPlayed,
    paidAsAgreed: outcomes.filter((row) => row.paidAsAgreed === true).length,
    notPaidAsAgreed: outcomes.filter((row) => row.paidAsAgreed === false).length,
    latestRebook: (latest?.wouldRebook ?? null) as VenueRebookAnswer | null
  };
}
