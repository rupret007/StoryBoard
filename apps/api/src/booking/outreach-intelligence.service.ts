import { possibleArtistSource } from "./public-artist-sources";
import { loadBandVoiceContext } from "../band-preferences/band-preferences.service";
import { applyBandVoiceToDraft } from "@storyboard/shared";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  bandInstantDay,
  bandShortDayLabel,
  bandTimeZone,
  generateTailoredPitch,
  isBookingOptedOut,
  isLoggedReplyThread,
  outreachProfileLink,
  outreachStages,
  isSampleRecord,
  outreachWritingRulesSchema,
  planOutreachWaves,
  type NetworkTouchKindValue,
  type OutreachProfile,
  type OutreachTarget,
  type OutreachWorkspace
} from "@storyboard/shared";
import { PrismaService } from "../prisma/prisma.service";
import { doNotContactRecipients } from "./venue-do-not-contact";

const contact = { select: { artistId: true, email: true, venueId: true, contactKind: true } };
const activity: Record<NetworkTouchKindValue, string> = {
  reply_logged: "Reply logged", met_in_person: "Met in person", played_together: "Played together",
  starter_drafted: "Introduction drafted", nudge_drafted: "Follow-up drafted", note: "Note added"
};
const blocked = "This contact opted out or was marked do not contact.";

@Injectable()
export class OutreachIntelligenceService {
  constructor(private readonly prisma: PrismaService) {}

  async workspace(artistId: string, now = new Date(), targetId?: string): Promise<OutreachWorkspace> {
    const db = this.prisma.client;
    const where = { artistId, ...(targetId ? { id: targetId } : {}) };
    const [artist, prospects, connections, optOuts, blockedRooms] = await Promise.all([
      db.artist.findUniqueOrThrow({
        where: { id: artistId },
        select: { name: true, slug: true, bookingProfile: true, managerSettings: { select: { timezone: true } } }
      }),
      db.bookingProspect.findMany({
        where,
        include: {
          contact,
          venue: { select: { artistId: true, genres: true, capacity: true, notes: true } },
          campaignRecipients: {
            where: { campaign: { artistId } },
            orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
            take: 1,
            include: {
              contact,
              campaign: { select: { dateWindowStart: true, dateWindowEnd: true } },
              replies: {
                where: { artistId },
                orderBy: { receivedAt: "desc" },
                take: 1,
                select: { summary: true, snippet: true, providerThreadId: true, intent: true }
              },
              deliveries: {
                where: { artistId, providerThreadId: { not: null } },
                orderBy: { createdAt: "desc" },
                take: 1,
                select: { providerThreadId: true }
              }
            }
          }
        }
      }),
      db.networkConnection.findMany({
        where: { ...where, status: { not: "archived" }, kind: { not: "scene" } },
        include: {
          contact,
          touches: { where: { artistId }, orderBy: { occurredAt: "desc" }, take: 1 },
          introducedBy: { select: { id: true, artistId: true, status: true, name: true, notes: true } },
          venues: {
            where: { venue: { artistId } }, take: 2, orderBy: [{ createdAt: "desc" }, { venueId: "asc" }],
            select: { connectionId: true, relation: true, venue: { select: { artistId: true, name: true, notes: true } } }
          }
        }
      }),
      db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } }),
      db.venue.findMany({ where: { artistId, doNotContact: true }, select: { id: true } })
    ]);
    const rooms = new Set(blockedRooms.map((room) => room.id));
    const blockedRecipients = await doNotContactRecipients(
      db,
      artistId,
      prospects.flatMap((p) => p.campaignRecipients.map((r) => r.id))
    );
    const saved = artist.bookingProfile;
    const profile: OutreachProfile = {
      ...saved,
      bandName: artist.name,
      outreachWritingRules: outreachWritingRulesSchema.parse(saved?.outreachWritingRules ?? {})
    };
    function quality(person: { artistId: string; email: string | null; venueId: string | null } | null) {
      const local = person?.artistId === artistId ? person : null;
      return {
        hasEmail: Boolean(local?.email),
        hasContact: Boolean(local),
        blockedReason:
          (local?.email && isBookingOptedOut(local.email, optOuts)) ||
          (local?.venueId && rooms.has(local.venueId))
            ? blocked
            : null
      };
    }
    const targets: OutreachTarget[] = prospects.map((p) => {
      const r = p.campaignRecipients[0];
      const reply = r?.replies[0];
      const venue = p.venue?.artistId === artistId ? p.venue : null;
      const thread = reply?.providerThreadId;
      const person = r?.contact ?? p.contact;
      const details = quality(person);
      const sample = isSampleRecord({
        artistSlug: artist.slug, email: person?.artistId === artistId ? person.email : null,
        notes: [p.notes, venue?.notes].join(" ")
      });
      const window = [r?.campaign.dateWindowStart, r?.campaign.dateWindowEnd]
        .flatMap((date) => (date ? [date.toISOString().slice(0, 10)] : []))
        .join(" to ");
      return {
        id: p.id,
        name: p.name,
        kind: person?.artistId === artistId && person.contactKind === "promoter" ? "promoter" : "venue",
        city: p.city,
        ...(p.kind && p.kind !== "venue" ? { eventKind: p.kind } : {}),
        savedLink: sample ? null : outreachProfileLink(p.websiteUrl),
        sample,
        window,
        genres: venue?.genres ?? [],
        capacity: p.capacity ?? venue?.capacity ?? null,
        notes: [p.notes, venue?.notes].join(" "),
        ...details,
        blockedReason:
          p.status === "disqualified"
            ? "This lead was ruled out in Find shows."
            : (p.venueId && rooms.has(p.venueId)) || (r && blockedRecipients.has(r.id))
              ? blocked
              : details.blockedReason,
        status: r?.status ?? p.status,
        replyIntent: reply ? (reply.intent ?? "unknown") : null,
        replySummary: reply?.summary ?? reply?.snippet ?? r?.outcomeNote ?? null,
        providerThreadId:
          thread && !isLoggedReplyThread(thread) ? thread : (r?.deliveries[0]?.providerThreadId ?? null),
        followUpDueAt: r?.followUpDueAt?.toISOString() ?? null
      };
    });
    for (const connection of connections) {
      const touch = connection.touches.find(row => row.artistId === artistId && row.connectionId === connection.id);
      const details = quality(connection.contact);
      const sample = isSampleRecord({ artistSlug: artist.slug, notes: connection.notes,
        email: connection.contact?.artistId === artistId ? connection.contact.email : null });
      const networkHistory: string[] = [];
      if (!sample && !targetId) {
        const via = connection.introducedBy;
        if (via?.artistId === artistId && via.id === connection.introducedById && via.status === "active" &&
            !isSampleRecord({ notes: via.notes })) {
          networkHistory.push("Introduced by " + via.name);
        }
        const when = bandInstantDay(touch?.sentAt ?? touch?.occurredAt, artist.managerSettings?.timezone);
        if (touch && when) {
          const action = touch.sentAt && (touch.kind === "starter_drafted" || touch.kind === "nudge_drafted")
            ? "Marked sent" : activity[touch.kind];
          networkHistory.push(action + " \u00b7 " + bandShortDayLabel(when));
        }
        // Discovery collects venue dates across acts. It cannot verify that this
        // act played a particular night, even after the suggestion was accepted.
        const meta = connection.sourceMetadata;
        const inferred = connection.status === "suggested" ||
          (meta && typeof meta === "object" && !Array.isArray(meta) && meta.source === "discovery");
        for (const link of connection.venues ?? []) {
          if (link.connectionId !== connection.id || link.venue.artistId !== artistId || isSampleRecord({ notes: link.venue.notes })) continue;
          const verb = link.relation === "played" ? (inferred ? "Possible connection to" : "Played at") :
            link.relation === "works" ? "Works at" :
            link.relation === "books" ? "Books at" : null;
          if (verb) networkHistory.push(verb + " " + link.venue.name);
        }
      }
      targets.push({
        id: connection.id,
        ...(networkHistory.length ? { networkHistory } : {}),
        name: connection.name,
        city: connection.homeCity,
        sample,
        venueStaff: connection.kind === "venue_staff",
        savedLink: sample ? null : outreachProfileLink(connection.link),
        possibleSource: !sample && !connection.link && connection.kind === "band"
          ? possibleArtistSource(connection.name, connection.homeCity, now) : null,
        kind: connection.kind === "band" || connection.kind === "promoter" ? connection.kind : "venue",
        genres: connection.genres,
        notes: connection.notes,
        ...details,
        blockedReason:
          connection.doNotContact || touch?.outcome === "asked_to_stop" ? blocked : details.blockedReason,
        showSwap: touch?.ask === "show_trade",
        status: touch?.outcome ?? (touch?.sentAt ? "sent" : (touch?.kind ?? "queued")),
        replySummary: touch?.summary ?? null
      });
    }
    const plan = planOutreachWaves(targets, profile, {
      now,
      timeZone: bandTimeZone(artist.managerSettings?.timezone)
    });
    const counts = Object.fromEntries(
      Object.keys(outreachStages).map((key) => [key, 0])
    ) as OutreachWorkspace["counts"];
    for (const row of [...plan.wave1, ...plan.wave2, ...plan.excluded]) counts[row.stage]++;
    return { profile, plan, counts };
  }

  async pitch(artistId: string, targetId: string, window?: string) {
    const { profile, plan } = await this.workspace(artistId, new Date(), targetId);
    const target = [...plan.wave1, ...plan.wave2, ...plan.excluded].find((row) => row.id === targetId);
    if (!target) throw new NotFoundException("Target not found.");
    if (target.excluded || ["passed", "booked"].includes(target.stage)) {
      throw new BadRequestException(target.reason ?? "This conversation is closed.");
    }
    if (!target.city?.trim()) throw new BadRequestException("Add the city where you want to play before drafting this pitch.");
    return applyBandVoiceToDraft(generateTailoredPitch(target, profile, window ? { window } : {}), await loadBandVoiceContext(this.prisma.client, artistId));
  }
}
