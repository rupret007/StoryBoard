import { z } from "zod";

const emailSchema = z.email().max(254);
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** A report applies to this recipient's reviewed drafts, never the whole batch. */
export function manualCampaignOverlap(
  artistId: string,
  recipient: {
    id: string;
    campaignId: string;
    manualSendReportedAt: Date | null;
    contact: { artistId: string; email: string | null } | null;
  } | null,
  payloads: readonly unknown[]
): { emails: string[]; at: Date } | null {
  if (!recipient?.manualSendReportedAt) return null;
  const emails = new Set<string>();
  for (const payload of payloads) {
    const { campaign, drafts } = object(payload);
    const context = object(campaign);
    if (context.campaignId !== recipient.campaignId || !Array.isArray(context.recipients) ||
        !Array.isArray(drafts) || context.recipients.length !== drafts.length) continue;
    const indexes = context.recipients.flatMap((row, index) => object(row).recipientId === recipient.id ? [index] : []);
    if (indexes.length !== 1) continue;
    const email = object(object(drafts[indexes[0]!]).message).to;
    if (typeof email === "string" && emailSchema.safeParse(email.trim()).success) emails.add(email.trim().toLowerCase());
  }
  // Historical records may lack a usable mapping. Use the current same-band
  // contact when none of the executed draft addresses can be recovered.
  const contact = recipient.contact;
  if (!emails.size && contact?.artistId === artistId && contact.email && emailSchema.safeParse(contact.email.trim()).success) {
    emails.add(contact.email.trim().toLowerCase());
  }
  return emails.size ? { emails: [...emails], at: recipient.manualSendReportedAt } : null;
}
