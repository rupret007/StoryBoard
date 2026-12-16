import { normalizeMailbox } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

type Db = Prisma.TransactionClient;
const DAY_MS = 86_400_000;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Only owners of both workspaces may receive a boolean overlap signal.
 * Never return sibling IDs, messages, names or timestamps to the caller. */
export async function crossBandOutreach(
  db: Db, artistId: string, operatorId: string | undefined, emails: readonly string[], now: Date
): Promise<Set<string>> {
  const candidates = new Set(emails.map(normalizeMailbox).filter((email) => email.includes("@")));
  if (!operatorId || !candidates.size) return new Set();
  const memberships = await db.artistMembership.findMany({
    where: { operatorId, role: "owner" }, select: { artistId: true }
  });
  if (!memberships.some((row) => row.artistId === artistId)) return new Set();
  const siblings = memberships.map((row) => row.artistId).filter((id) => id !== artistId);
  if (!siblings.length) return new Set();
  const since = new Date(now.getTime() - 14 * DAY_MS);
  const [approvals, touches, pitches, sentPitches, deliveries, manualReports] = await Promise.all([
    db.approvalRequest.findMany({
      where: {
        artistId: { in: siblings },
        OR: [
          { actionType: { in: ["outbound_email_batch", "outbound_email_send_batch"] }, status: { in: ["proposed", "pending", "approved"] } },
          // A created Gmail draft can still be sent manually. Keep a bounded
          // warning until it ages out; executed send batches use delivery records.
          { actionType: "outbound_email_batch", status: "executed", updatedAt: { gte: since } }
        ]
      }, select: { payload: true }
    }),
    db.networkTouch.findMany({
      where: { artistId: { in: siblings }, sentAt: { gte: since } }, select: { sentTo: true }
    }),
    db.bookingAgentAction.findMany({
      where: { artistId: { in: siblings }, kind: "first_pitch", status: { in: ["drafted", "approval_requested"] } },
      select: { targetEmail: true }
    }),
    db.bookingAgentAction.findMany({
      where: { artistId: { in: siblings }, kind: "first_pitch", status: "sent", updatedAt: { gte: since } },
      select: { targetEmail: true }
    }),
    db.bookingCampaignDelivery.findMany({
      where: {
        artistId: { in: siblings }, status: { in: ["sent", "sending", "unknown"] },
        OR: [{ sentAt: { gte: since } }, { attemptedAt: { gte: since } }]
      },
      select: { recipient: { select: { contact: { select: { email: true, artistId: true } } } } }
    }),
    db.bookingCampaignRecipient.findMany({
      where: {
        manualSendReportedAt: { gte: since }, campaign: { artistId: { in: siblings } },
        prospect: { artistId: { in: siblings } }
      },
      select: { campaign: { select: { artistId: true } }, contact: { select: { email: true, artistId: true } } }
    })
  ]);
  const matches = new Set<string>();
  const note = (email: unknown) => {
    if (typeof email !== "string") return;
    const key = normalizeMailbox(email);
    if (candidates.has(key)) matches.add(key);
  };
  const notePayload = (payload: unknown) => {
    const drafts = object(payload).drafts;
    if (Array.isArray(drafts)) for (const draft of drafts) note(object(object(draft).message).to);
  };
  for (const approval of approvals) notePayload(approval.payload);
  for (const delivery of deliveries) {
    const contact = delivery.recipient?.contact;
    if (contact && siblings.includes(contact.artistId)) note(contact.email);
  }
  for (const report of manualReports) {
    if (report.contact?.artistId === report.campaign.artistId) note(report.contact.email);
  }
  for (const touch of touches) note(touch.sentTo);
  for (const pitch of [...pitches, ...sentPitches]) note(pitch.targetEmail);
  return matches;
}
