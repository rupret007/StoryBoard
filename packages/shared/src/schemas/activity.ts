import { z } from "zod";
import { outreachStages } from "../outreach-intelligence";

const label = z.string().trim().min(1).max(250);
const instant = z.iso.datetime({ offset: true });

export const activityIngestSchema = z.strictObject({
  category: z.enum(["outreach", "reply", "social", "booking", "system"]),
  action: label,
  title: label,
  summary: z.string().trim().min(1).max(4000),
  channel: label.optional(),
  recipientName: label.optional(),
  recipientEmail: z.email().optional(),
  providerThreadId: label.optional(),
  wave: z.union([label, z.int().positive()]).optional(),
  pipelineStage: z.enum(Object.keys(outreachStages)).optional(),
  nextActionDueAt: instant.optional(),
  externalUrl: z.httpUrl().max(2000).optional(),
  externalRef: label.optional(),
  occurredAt: instant.optional(),
  metadata: z.record(z.string(), z.json()).optional()
});
