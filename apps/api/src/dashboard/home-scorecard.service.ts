import { bookingSendEvidence } from "../booking/booking-send-evidence";
import { Injectable } from "@nestjs/common";
import { isDeliverableEmail, isSampleRecord, safeExternalUrl, type HomeMetric, type HomeScorecard } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";

const relations = {
  contact: { select: { artistId: true, notes: true, email: true } },
  venue: { select: { artistId: true, notes: true, name: true } }
} as const;
const prospect = {
  ...relations, id: true, artistId: true, name: true, notes: true, websiteUrl: true,
  sourceSystem: true, sourceRef: true, sourceMetadata: true, venueId: true
} as const;
const recipient = {
  id: true, prospect: { select: { artistId: true } },
  campaign: { select: { artistId: true, id: true } }
} as const;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function genuine(id: unknown): id is string {
  return typeof id === "string" && !!id.trim() && !/^(mock|demo|sample|simulated|manual|logged|test|fake|unknown)(?:[-_:]|$)/i.test(id.trim());
}

type Prospect = Prisma.BookingProspectGetPayload<{ select: typeof prospect }>;
function liveRelations(artistId: string, { contact, venue }: Pick<Prospect, "contact" | "venue">) {
  return (!contact || (contact.artistId === artistId && !isSampleRecord(contact))) &&
    (!venue || (venue.artistId === artistId && !isSampleRecord({ notes: venue.notes, text: venue.name })));
}

function liveProspect(artistId: string, row: Prospect) {
  const meta = object(row.sourceMetadata);
  return row.artistId === artistId && liveRelations(artistId, row) &&
    !isSampleRecord({ recipientId: row.id, notes: row.notes, text: row.name, website: row.websiteUrl,
      isSample: meta.isSample === true, isDemo: meta.isDemo === true,
      email: String(meta.publicBookingEmail ?? ""), sourceUrl: String(meta.sourceUrl ?? "") }) &&
    (!row.websiteUrl || safeExternalUrl(row.websiteUrl)) &&
    (!meta.sourceUrl || safeExternalUrl(String(meta.sourceUrl))) &&
    (!row.sourceSystem || row.sourceSystem === "manual" || genuine(row.sourceSystem)) && meta.mode !== "mock" && meta.adapterMode !== "mock" &&
    (!row.sourceRef || genuine(row.sourceRef.replace(/^venue:/, ""))) &&
    !Object.values(object(meta.discoverySources)).some((source) => object(source).mode === "mock");
}

function liveRecipient(artistId: string, row: Prisma.BookingCampaignRecipientGetPayload<{ select: typeof recipient }>) {
  return row.campaign.artistId === artistId && genuine(row.campaign.id) &&
    genuine(row.id) && row.prospect.artistId === artistId && !isSampleRecord({ recipientId: row.id });
}

// The approved draft records the destination at send time, even if the contact changes.
function sampleDestination(payload: Prisma.JsonValue, recipientId: string) {
  const { campaign, followUp, drafts } = object(payload);
  const recipients = object(campaign ?? followUp).recipients;
  if (!Array.isArray(recipients) || !Array.isArray(drafts)) return false;
  const index = recipients.findIndex((entry) => object(entry).recipientId === recipientId);
  const message = object(object(drafts[index]).message);
  const email = String(message.to ?? "").trim();
  // Check the saved address, never a later CRM edit. The public host check
  // also excludes reserved example domains with otherwise deliverable TLDs.
  return !isDeliverableEmail(email) || !safeExternalUrl("https://" + email.split("@")[1]) ||
    isSampleRecord({ email, text: String(message.subject ?? "") });
}

// Keep only distinct identities between pages. Never truncate an all time total on failure.
async function metric<T extends { id: string }>(
  read: (page: { take: number; orderBy: { id: "asc" }; cursor?: { id: string }; skip?: number }) => Promise<T[]>,
  identity: (row: T) => string | null
): Promise<HomeMetric> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  try {
    for (;;) {
      const rows: T[] = await read({ take: 250, orderBy: { id: "asc" }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      for (const row of rows) {
        const key = identity(row);
        if (key) seen.add(key);
      }
      if (rows.length < 250) return { state: "available", value: seen.size };
      cursor = rows.at(-1)!.id;
    }
  } catch {
    return { state: "unavailable" };
  }
}

@Injectable()
export class HomeScorecardService {
  constructor(private readonly prisma: PrismaService) {}

  async read(artistId: string, now = new Date()): Promise<HomeScorecard> {
    const db = this.prisma.client;
    const { slug } = await db.artist.findUniqueOrThrow({ where: { id: artistId }, select: { slug: true } });
    const postsScheduled = { state: "not_tracked" } as const;
    const base = { artistId, asOf: now.toISOString(), period: "all_time", postsScheduled } as const;
    if (isSampleRecord({ artistId, artistSlug: slug })) {
      const hidden = { state: "unavailable" } as const;
      return { ...base, workspace: "sample", venuesResearched: hidden, pitchesSent: hidden,
        bookingReplies: hidden, showsBooked: hidden, postsPublished: hidden };
    }

    const [venuesResearched, pitchesSent, bookingReplies, showsBooked, postsPublished] = await Promise.all([
      metric((page) => db.bookingProspect.findMany({
        ...page, where: { artistId, kind: "venue", OR: [
          { sourceMetadata: { path: ["discoverySources", "ticketmaster", "mode"], equals: "real" } },
          { sourceSystem: "ticketmaster", sourceMetadata: { path: ["signalType"], equals: "venue" } }
        ] },
        select: prospect
      }), (row) => {
        if (!liveProspect(artistId, row)) return null;
        // Market search saves a provider signal. Agent discovery can enrich an existing CRM row.
        const meta = object(row.sourceMetadata);
        const source = object(object(meta.discoverySources).ticketmaster);
        const signal = row.sourceSystem === "ticketmaster" && meta.signalType === "venue" &&
          genuine(meta.providerId) && row.sourceRef === `venue:${meta.providerId}`;
        if (!signal && source.mode !== "real") return null;
        const url = safeExternalUrl(String(source.sourceUrl ?? ""));
        if (source.sourceUrl && !url) return null;
        return row.venueId ?? (row.sourceSystem === "ticketmaster" ? row.sourceRef : null) ?? url ?? row.id;
      }),
      metric((page) => db.bookingCampaignDelivery.findMany({
        ...page, where: { artistId, status: "sent", sentAt: { not: null }, providerMessageId: { not: null }, approval: { artistId } },
        select: { id: true, status: true, sentAt: true, providerMessageId: true, recipient: { select: recipient },
          approval: { select: { artistId: true, status: true, actionType: true, payload: true } } }
      }), (row) => genuine(row.providerMessageId) && liveRecipient(artistId, row.recipient) &&
        bookingSendEvidence(row, artistId, row.recipient.campaign.id, row.recipient.id).receipt === "verified" &&
        !sampleDestination(row.approval.payload, row.recipient.id) ? row.providerMessageId : null),
      metric((page) => db.bookingReply.findMany({
        ...page, where: { artistId, providerMessageId: { not: { startsWith: "logged:" } } },
        select: { id: true, providerMessageId: true, providerThreadId: true, fromEmail: true, subject: true, recipient: { select: recipient } }
      }), (row) => genuine(row.providerMessageId) && genuine(row.providerThreadId) && liveRecipient(artistId, row.recipient) &&
        !!row.fromEmail.trim() && !isSampleRecord({ email: row.fromEmail, text: row.subject }) ? row.providerMessageId : null),
      metric((page) => db.bandEvent.findMany({
        ...page, where: { artistId, type: "gig", status: { in: ["confirmed", "completed"] } },
        select: { ...relations, id: true, title: true, locationName: true, productionNotes: true, postShowNotes: true }
      }), (row) => liveRelations(artistId, row) && !isSampleRecord({ recipientId: row.id, text: row.title,
        notes: [row.locationName, row.productionNotes, row.postShowNotes].join(" ") }) ? row.id : null),
      metric((page) => db.socialSendLog.findMany({
        ...page, where: { artistId, platform: { in: ["facebook", "instagram"] }, adapterMode: "real", outcome: "sent", targetId: { not: null },
          externalPostId: { not: null }, post: { artistId }, target: { isDraftOnly: false, post: { artistId } },
          requestSummary: { path: ["deliveryState"], equals: "published" } },
        select: { id: true, postId: true, targetId: true, platform: true, externalPostId: true, accountExternalId: true,
          post: { select: { note: true } }, requestSummary: true,
          target: { select: { postId: true, platform: true, externalPostUrl: true } } }
      }), (row) => {
        const summary = object(row.requestSummary);
        if (isSampleRecord({ notes: row.post.note, recipientId: row.postId,
          isSample: summary.isSample === true, isDemo: summary.isDemo === true })) return null;
        return row.target?.postId === row.postId && row.target.platform === row.platform &&
          genuine(row.externalPostId) && genuine(row.accountExternalId) && genuine(row.targetId) &&
          (!row.target.externalPostUrl || safeExternalUrl(row.target.externalPostUrl)) ? row.targetId : null;
      })
    ]);
    return { ...base, workspace: "live", venuesResearched, pitchesSent, bookingReplies, showsBooked, postsPublished };
  }
}
