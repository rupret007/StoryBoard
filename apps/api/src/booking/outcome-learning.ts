import { createHash } from "node:crypto";
import { learnOutcomes, outcomeBooked, outcomeVenueType, type OutcomeLearning, type OutcomePitch } from "@storyboard/shared";
import type { PrismaClient } from "../generated/prisma/client";

/** Pitches read for learning. Older ones still count up to this many. */
export const OUTCOME_PITCH_LIMIT = 5000;

type Db = Pick<PrismaClient, "bookingCampaignDelivery">;

function localParts(at: Date, zone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(at);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.find((part) => part.type === "weekday")?.value ?? "");
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? "0") % 24;
  return { weekday: weekday < 0 ? at.getUTCDay() : weekday, hour };
}

/**
 * This band's sent pitches as learning rows: one per recipient (its first
 * sent email), with whether a real reply came back and whether it booked.
 * Read-only.
 */
export async function loadOutcomeLearning(db: Db, artistId: string, zone: string): Promise<OutcomeLearning & { truncated: boolean }> {
  const deliveries = await db.bookingCampaignDelivery.findMany({
    where: { artistId, status: "sent", sentAt: { not: null } },
    orderBy: [{ sentAt: "asc" }, { id: "asc" }],
    take: OUTCOME_PITCH_LIMIT,
    select: {
      sentAt: true,
      recipient: {
        select: {
          id: true,
          campaign: { select: { subjectTemplate: true, bodyTemplate: true } },
          prospect: { select: { kind: true, venue: { select: { capacity: true } } } },
          opportunity: { select: { stage: true, event: { select: { status: true } } } },
          replies: { where: { artistId }, select: { receivedAt: true, intent: true } }
        }
      }
    }
  });
  const seen = new Set<string>();
  const pitches: OutcomePitch[] = [];
  for (const delivery of deliveries) {
    const recipient = delivery.recipient;
    if (seen.has(recipient.id) || !delivery.sentAt) continue;
    seen.add(recipient.id);
    const sentAt = delivery.sentAt;
    const subject = recipient.campaign.subjectTemplate.trim();
    const templateKey = createHash("sha256").update(`${subject}\n${recipient.campaign.bodyTemplate.trim()}`).digest("hex").slice(0, 12);
    const { weekday, hour } = localParts(sentAt, zone);
    const opportunity = recipient.opportunity;
    pitches.push({
      templateKey,
      templateLabel: `Subject "${subject.slice(0, 60)}${subject.length > 60 ? "…" : ""}"`,
      venueType: outcomeVenueType(recipient.prospect.kind, recipient.prospect.venue?.capacity ?? null),
      sendWeekday: weekday,
      sendHour: hour,
      // An out-of-office note is not a reply.
      replied: recipient.replies.some((reply) => reply.receivedAt >= sentAt && reply.intent !== "out_of_office"),
      // Only a confirmed or completed show is a booking; draft, hold and cancelled shows are not.
      booked: outcomeBooked(opportunity?.stage ?? null, opportunity?.event?.status ?? null)
    });
  }
  return { ...learnOutcomes(pitches), truncated: deliveries.length === OUTCOME_PITCH_LIMIT };
}

