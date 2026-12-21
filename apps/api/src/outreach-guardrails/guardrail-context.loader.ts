import { z } from "zod";
import { NETWORK_SOURCE_KEY_PREFIX, isLoggedReplyThread, outboundEmailBatchPayloadSchema, type GuardrailContext, type OutreachDraft,
  type RecipientKind } from "@storyboard/shared";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";
import { loadBandVoiceContext } from "../band-preferences/band-preferences.service";

const envelope = z.object({
  drafts: z.array(z.object({ message: z.looseObject({}) }).loose()).max(25)
}).loose();

function addresses(records: Record<string, unknown>[], key: string) {
  return records.flatMap(record => Object.entries(record).flatMap(([name, value]) =>
    name.trim().toLowerCase().replaceAll("-", "") === key
      ? z.union([z.string(), z.array(z.string())]).parse(value) : []));
}

function resolveKind(value?: string): RecipientKind | null {
  switch (value) {
    case "band": return "local_band";
    case "venue_group": case "venue_staff": return "venue";
    case "venue": case "promoter": case "festival": case "fan": case "local_band": case "press_radio": return value;
    default: return null;
  }
}

export async function loadGuardrailContext(db: Prisma.TransactionClient, row: ApprovalRequest, contentHash: string) {
  const { artistId } = row;
  const raw = envelope.parse(row.payload);
  const payload = outboundEmailBatchPayloadSchema.parse(row.payload);
  const emails = payload.drafts.map(d => d.message.to.trim().toLowerCase());
  const where = { artistId };
  const byAddress = { artistId, email: { in: emails, mode: "insensitive" as const } };
  const orderBy = { id: "asc" as const };
  const batch = payload.campaign ?? payload.followUp;
  const [voice, profile, artist, signer, contacts, connections, venues, organizations, fans, reply, recipients, played] = await Promise.all([
    loadBandVoiceContext(db, artistId),
    db.artistBookingProfile.findUnique({ where, select: { homeCity: true, typicalDraw: true } }),
    db.artist.findUnique({ where: { id: artistId }, select: { name: true } }),
    db.bandReplyVoice.findUnique({ where, select: { signerName: true, signOff: true } }),
    db.contact.findMany({ where: byAddress, orderBy, select: { id: true, email: true, contactKind: true, venueId: true } }),
    db.networkConnection.findMany({ where, orderBy, select: { id: true, name: true, kind: true, contactId: true, homeCity: true } }),
    db.venue.findMany({ where, orderBy, select: { id: true, name: true, city: true, organizationId: true } }),
    db.bookingOrganization.findMany({ where, orderBy, select: { id: true, kind: true } }),
    db.fan.findMany({ where: byAddress, orderBy, select: { email: true, consent: true, unsubscribedAt: true } }),
    payload.bookingReplyId !== undefined ? db.bookingReply.findFirstOrThrow({
      where: { artistId, id: payload.bookingReplyId }, select: { hadCc: true, replyToMismatch: true, fromEmail: true, providerThreadId: true, opportunityId: true }
    }) : null,
    batch ? db.bookingCampaignRecipient.findMany({ where: { campaign: { artistId, id: batch.campaignId },
      id: { in: batch.recipients.map(r => r.recipientId) }, prospect: { artistId } },
      select: { id: true, prospectId: true, opportunityId: true } }) : [],
    db.bandEvent.findMany({ where: { artistId, type: "gig", status: "completed" }, select: { venueId: true } })
  ]);
  const prospects = await db.bookingProspect.findMany({ where: { artistId, OR: [
    { contactId: { in: contacts.map(c => c.id) } }, { id: { in: recipients.map(r => r.prospectId) } },
    ...(row.opportunityId ? [{ opportunityId: row.opportunityId }] : [])
  ] }, orderBy, select: { id: true, contactId: true, venueId: true, name: true, kind: true, city: true, opportunityId: true } });
  const inputs = [];
  for (const [index, draft] of payload.drafts.entries()) {
    const { message } = draft;
    const email = emails[index]!;
    const contact = contacts.find(c => c.email?.toLowerCase() === email);
    const connection = connections.find(c => c.contactId === contact?.id);
    const recipient = recipients.find(r => r.id === batch?.recipients[index]?.recipientId);
    const prospect = recipient ? prospects.find(p => p.id === recipient.prospectId) :
      prospects.find(p => p.contactId === contact?.id || (row.opportunityId && p.opportunityId === row.opportunityId));
    const opportunityId = recipient?.opportunityId ?? reply?.opportunityId ?? row.opportunityId ?? prospect?.opportunityId;
    const opportunity = opportunityId ? await db.bookingOpportunity.findFirstOrThrow({
      where: { artistId, id: opportunityId }, select: { venueId: true, proposedFeeMinor: true }
    }) : null;
    const venueId = opportunity?.venueId ?? prospect?.venueId ?? contact?.venueId ?? draft.venueId;
    const venue = venues.find(v => v.id === venueId);
    const org = organizations.find(o => o.id === venue?.organizationId);
    const fan = fans.find(f => f.email.toLowerCase() === email);
    const kind = resolveKind(contact?.contactKind) ?? resolveKind(connection?.kind) ?? resolveKind(org?.kind) ??
      resolveKind(prospect?.kind) ?? (fan ? "fan" : venue ? "venue" : null);
    const scope = opportunityId ? { opportunityId } : row.eventId ? { eventId: row.eventId } : null;
    const confirmed = scope ? await db.billCommitment.findMany({
      where: { artistId, ...scope, status: "confirmed" }, select: { connectionId: true }
    }) : [];
    const deals = scope ? await db.dealOffer.findMany({ where: { artistId, ...scope, status: { in: ["accepted", "completed"] } },
      select: { offerAmountMinor: true } }) : [];
    const event = scope ? await db.bandEvent.findFirst({ where: { artistId, status: { not: "cancelled" },
      ...(opportunityId ? { opportunityId } : { id: row.eventId! }) }, select: { guaranteeMinor: true } }) : null;
    const context: GuardrailContext = {
      contentHash, recipientKind: kind, fanConsent: !!fan?.consent && !fan.unsubscribedAt,
      homeCity: profile?.homeCity ?? null, targetCity: venue?.city ?? prospect?.city ?? connection?.homeCity ?? null,
      venueName: venue?.name ?? prospect?.name ?? null,
      entities: [
        ...connections.filter(c => c.kind === "band" || c.kind === "promoter").map(c => ({
          id: c.id, name: c.name, venue: false, confirmed: confirmed.some(b => b.connectionId === c.id),
          played: false, recipient: c.contactId === contact?.id
        })),
        ...venues.map(v => ({ id: v.id, name: v.name, venue: true, confirmed: false,
          played: played.some(p => p.venueId === v.id), recipient: v.id === venueId }))
      ],
      fees: [opportunity?.proposedFeeMinor, event?.guaranteeMinor, ...deals.map(d => d.offerAmountMinor)]
        .filter((n): n is number => n != null).sort((a, b) => a - b),
      typicalDraw: profile?.typicalDraw ?? null, noDashes: voice.preferences.noDashes,
      bandName: artist?.name ?? null, networking: row.sourceKey?.startsWith(NETWORK_SOURCE_KEY_PREFIX) ?? false,
      signerName: signer?.signerName ?? null, signOff: signer?.signOff === "vary" ? null : signer?.signOff || voice.preferences.defaultSignOff || null,
      reply: reply ? { from: reply.fromEmail, hadCc: reply.hadCc, replyToMismatch: reply.replyToMismatch, threadId: isLoggedReplyThread(reply.providerThreadId) ? null : reply.providerThreadId } : null
    };
    const original = raw.drafts[index]!;
    const headers = message.headers ?? {};
    if (Object.entries(headers).some(([key, value]) => /[\r\n]/.test(key + value)) || /[\r\n]/.test(message.subject))
      throw new Error("Invalid mail header");
    const records = [raw, original, original.message, headers];
    const input: OutreachDraft = {
      channel: "email", subject: message.subject, body: message.body,
      links: message.body.match(/https?:\/\/\S+/gi) ?? [], threadId: message.threadId ?? null,
      to: addresses(records, "to").flatMap(a => a.split(/[,;]/)), cc: addresses(records, "cc"), bcc: addresses(records, "bcc"),
      replyTo: addresses(records, "replyto"), intent: draft.intent ?? payload.intent ?? null
    };
    inputs.push({ draft: input, context });
  }
  return inputs;
}
