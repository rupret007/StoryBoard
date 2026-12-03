import { z } from "zod";

export const gmailDraftSchema = z.object({
  to: z.string().min(1),
  subject: z.string().min(1),
  body: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  threadId: z.string().min(1).optional(),
  inReplyTo: z.string().min(1).optional()
});

export const outboundEmailBatchPayloadSchema = z.object({
  drafts: z
    .array(
      z.object({
        venueId: z.string().optional(),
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
            followUpDueAt: z.string().datetime({ offset: true })
          })
        )
        .min(1),
      deliveryMode: z.enum(["draft_only", "send_on_execution"]).optional()
    })
      .strict()
      .optional(),
  bookingReplyId: z.string().optional()
});

export const calendarHoldItemSchema = z.object({
  title: z.string().min(1),
  start: z.string().min(1),
  end: z.string().min(1),
  timeZone: z.string().optional(),
  kind: z.enum(["hold", "confirmed"]).optional()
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
