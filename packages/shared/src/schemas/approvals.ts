import { outreachIntentSchema } from "../outreach-guardrails/types";
import { z } from "zod";

export const gmailDraftSchema = z.object({
  to: z.string().min(1),
  subject: z.string().min(1),
  body: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  threadId: z.string().min(1).optional(),
  inReplyTo: z.string().min(1).optional()
});

/** ISO-8601 datetime with an offset. The only form accepted for `campaign.recipients[].followUpDueAt`. */
export const campaignFollowUpDueAtSchema = z.string().datetime({ offset: true });

export const outboundEmailBatchPayloadSchema = z.object({
  intent: outreachIntentSchema.optional(),
  drafts: z
    .array(
      z.object({
        venueId: z.string().optional(),
        intent: outreachIntentSchema.optional(),
        message: gmailDraftSchema
      })
    )
    .min(1),
  campaign: z
    .object({
      campaignId: z.string().min(1),
      recipients: z
        .array(
          z.object({
            recipientId: z.string().min(1),
            followUpDueAt: campaignFollowUpDueAtSchema
          })
        )
        .min(1),
      deliveryMode: z.enum(["draft_only", "send_on_execution"]).optional()
    })
      .strict()
      .optional(),
  /** Follow-up context: the drafts continue earlier campaign pitches. */
  followUp: z
    .object({
      campaignId: z.string().min(1),
      step: z.number().int().min(1).max(2),
      deliveryMode: z.enum(["draft_only", "send_on_execution"]),
      calendar: z.object({
        start: z.iso.date().nullable(),
        end: z.iso.date().nullable(),
        nights: z.array(z.iso.date()).max(6)
      }).strict().optional(),
      scheduledPitchSentAt: z.iso.datetime({ offset: true }).optional(),
      scheduledMailboxId: z.string().min(1).optional(),
      recipients: z
        .array(z.object({ recipientId: z.string().min(1) }).strict())
        .min(1)
    })
    .strict()
    .optional(),
  bookingReplyId: z.string().optional()
}).refine((payload) => !(payload.campaign && payload.followUp), {
  message: "An approval is either a campaign pitch or a follow-up, not both"
}).refine((payload) => !payload.followUp || payload.followUp.recipients.length === payload.drafts.length, {
  message: "Each follow-up draft needs exactly one recipient"
}).refine((payload) => !payload.followUp?.scheduledPitchSentAt ||
  (payload.followUp.deliveryMode === "draft_only" && payload.followUp.recipients.length === 1), {
  message: "A scheduled follow-up must be a single draft"
});

export const calendarHoldItemSchema = z.object({
  title: z.string().min(1),
  start: z.string().min(1),
  end: z.string().min(1),
  timeZone: z.string().optional(),
  kind: z.enum(["hold", "confirmed"]).optional(),
  location: z.string().optional(),
  description: z.string().optional()
});

export const calendarHoldBatchPayloadSchema = z.object({
  holds: z.array(calendarHoldItemSchema).min(1)
});

export const driveEnsureFolderPayloadSchema = z.object({
  folderName: z.string().min(1)
});

export const bookingReplyConfirmPayloadSchema = z.object({
  replyId: z.string().min(1),
  opportunityId: z.string().min(1)
}).strict();

/**
 * A venue reply said someone else books. Approving adds that address as a
 * venue contact and makes it the pitch contact for the prospect. Nothing is
 * sent; the contact exists only after the approval runs.
 */
export const venueContactAddPayloadSchema = z.object({
  bookingReplyId: z.string().min(1),
  prospectId: z.string().min(1).nullable(),
  venueId: z.string().min(1).nullable(),
  email: z.string().trim().toLowerCase().email().max(320),
  fullName: z.string().trim().min(1).max(200).nullable(),
  reason: z.string().max(500)
}).strict();
export type VenueContactAddPayload = z.infer<typeof venueContactAddPayloadSchema>;

export type OutboundEmailBatchPayload = z.infer<
  typeof outboundEmailBatchPayloadSchema
>;
export type CalendarHoldBatchPayload = z.infer<
  typeof calendarHoldBatchPayloadSchema
>;
export type DriveEnsureFolderPayload = z.infer<
  typeof driveEnsureFolderPayloadSchema
>;
export type BookingReplyConfirmPayload = z.infer<
  typeof bookingReplyConfirmPayloadSchema
>;
