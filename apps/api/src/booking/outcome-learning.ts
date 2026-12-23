import { initialDraftForLearning, verifiedPitchForMetrics } from "./booking-send-evidence";
import { createHash } from "node:crypto";
import {
  learnOutcomes, outcomeBooked, outcomeVenueType, whatsWorking,
  type FunnelPitch, type OutcomeLearning, type OutcomePitch, type WhatsWorking
} from "@storyboard/shared";
import type { PrismaClient } from "../generated/prisma/client";

/** Pitches read for learning: the newest this many. Older ones drop off. */
export const OUTCOME_PITCH_LIMIT = 5000;

type Db = Pick<PrismaClient, "bookingCampaignDelivery">;
type FunnelDb = Pick<PrismaClient, "bookingCampaignDelivery" | "auditEvent">;

/** A booking at one of these stages, or with a show in one of these states, has been on hold or got further. */
const HELD_OR_LATER_STAGES: readonly string[] = ["hold", "confirmed"];
const HELD_OR_LATER_EVENT_STATUSES: readonly string[] = ["hold", "confirmed", "completed"];

type OutcomeRow = OutcomePitch & { opportunityId: string | null; heldNow: boolean };

function localParts(at: Date, zone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(at);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.find((part) => part.type === "weekday")?.value ?? "");
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? "0") % 24;
  return { weekday: weekday < 0 ? at.getUTCDay() : weekday, hour };
}

/** Recipient states that show the pitch reached the venue, even when StoryBoard only made a Gmail draft. */
export const PITCH_REACHED_RECIPIENT_STATUSES = ["sent", "replied", "declined", "booked"] as const;
/** Delivery states that can stand behind a pitch a person sent from Gmail (draft_only mode). */
const PERSON_SENT_DELIVERY_STATUSES = ["drafted"] as const;

/**
 * This band's sent pitches: one row per recipient (its first sent email),
 * with whether a real reply came back and whether it booked. Read-only.
 * A pitch counts with a real receipt for a public address, or when StoryBoard made
 * the Gmail draft (draft_only, the default) and the recipient has since been
 * marked sent or answered. A draft still sitting in Gmail is not a pitch.
 */
async function loadOutcomeRows(db: Db, artistId: string, zone: string): Promise<{ rows: OutcomeRow[]; truncated: boolean }> {
  const deliveries = await db.bookingCampaignDelivery.findMany({
    where: {
      artistId,
      approval: { artistId },
      recipient: { campaign: { artistId }, prospect: { artistId } },
      OR: [
        { status: "sent", sentAt: { not: null } },
        { status: { in: [...PERSON_SENT_DELIVERY_STATUSES] }, recipient: { OR: [
          { manualSendReportedAt: { not: null } },
          { campaign: { deliveryMode: "draft_only" }, status: { in: [...PITCH_REACHED_RECIPIENT_STATUSES] } }
        ] } }
      ]
    },
    // Newest first so the cap drops the oldest pitches, not the recent ones.
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: OUTCOME_PITCH_LIMIT,
    select: {
      id: true,
      status: true,
      providerMessageId: true,
      approval: { select: { artistId: true, status: true, actionType: true, payload: true } },
      sentAt: true,
      attemptedAt: true,
      updatedAt: true,
      recipient: {
        select: {
          id: true,
          manualSendReportedAt: true,
          campaign: { select: { id: true, subjectTemplate: true, bodyTemplate: true } },
          prospect: { select: { kind: true, venue: { select: { capacity: true } } } },
          opportunity: { select: { id: true, stage: true, event: { select: { status: true } } } },
          replies: { where: { artistId }, select: { receivedAt: true, intent: true } }
        }
      }
    }
  });
  const seen = new Set<string>();
  const rows: OutcomeRow[] = [];
  // When the pitch went out: the recorded send, else when the Gmail draft was made.
  const pitchedAt = (delivery: (typeof deliveries)[number]) => delivery.sentAt ?? delivery.recipient.manualSendReportedAt ?? delivery.attemptedAt ?? delivery.updatedAt;
  const oldestFirst = [...deliveries].sort((a, b) => pitchedAt(a).getTime() - pitchedAt(b).getTime() || a.id.localeCompare(b.id));
  // Walk the window oldest first so each recipient keeps its first sent email.
  for (const delivery of oldestFirst) {
    const recipient = delivery.recipient;
    if (seen.has(recipient.id)) continue;
    // A failed or simulated row must never consume the first-pitch slot.
    const counts = delivery.status === "sent"
      ? verifiedPitchForMetrics(delivery, artistId, recipient.campaign.id, recipient.id)
      : initialDraftForLearning(delivery, artistId, recipient.campaign.id, recipient.id, !!recipient.manualSendReportedAt);
    if (!counts) continue;
    seen.add(recipient.id);
    const sentAt = pitchedAt(delivery);
    const subject = recipient.campaign.subjectTemplate.trim();
    const templateKey = createHash("sha256").update(`${subject}\n${recipient.campaign.bodyTemplate.trim()}`).digest("hex").slice(0, 12);
    const { weekday, hour } = localParts(sentAt, zone);
    const opportunity = recipient.opportunity;
    const stage = opportunity?.stage ?? null;
    const eventStatus = opportunity?.event?.status ?? null;
    rows.push({
      templateKey,
      templateLabel: `Subject "${subject.slice(0, 60)}${subject.length > 60 ? "…" : ""}"`,
      venueType: outcomeVenueType(recipient.prospect.kind, recipient.prospect.venue?.capacity ?? null),
      sendWeekday: weekday,
      sendHour: hour,
      // An out-of-office note is not a reply.
      replied: recipient.replies.some((reply) => reply.receivedAt >= sentAt && reply.intent !== "out_of_office"),
      // Only a confirmed or completed show is a booking; draft, hold and cancelled shows are not.
      booked: outcomeBooked(stage, eventStatus),
      opportunityId: opportunity?.id ?? null,
      heldNow: (stage !== null && HELD_OR_LATER_STAGES.includes(stage)) || (eventStatus !== null && HELD_OR_LATER_EVENT_STATUSES.includes(eventStatus))
    });
  }
  return { rows, truncated: deliveries.length === OUTCOME_PITCH_LIMIT };
}

/** This band's sent pitches as learning rows. Read-only. */
export async function loadOutcomeLearning(db: Db, artistId: string, zone: string): Promise<OutcomeLearning & { truncated: boolean }> {
  const { rows, truncated } = await loadOutcomeRows(db, artistId, zone);
  const pitches: OutcomePitch[] = rows.map((row) => ({
    templateKey: row.templateKey, templateLabel: row.templateLabel, venueType: row.venueType,
    sendWeekday: row.sendWeekday, sendHour: row.sendHour, replied: row.replied, booked: row.booked
  }));
  return { ...learnOutcomes(pitches), truncated };
}

/**
 * Bookings of this band that were on hold at some point, from the audit log.
 * A released hold goes back to offer, so the current stage alone would miss it.
 */
async function everHeld(db: Pick<PrismaClient, "auditEvent">, artistId: string, opportunityIds: string[]) {
  if (!opportunityIds.length) return new Set<string>();
  const rows = await db.auditEvent.findMany({
    where: {
      artistId,
      aggregateId: { in: opportunityIds },
      OR: [
        { aggregateType: "BookingOpportunity", action: "booking.hold_placed" },
        { aggregateType: "BookingOpportunity", action: "booking.stage_changed", metadata: { path: ["to"], equals: "hold" } },
        { aggregateType: "booking_agent", action: "hold_placed" }
      ]
    },
    select: { aggregateId: true }
  });
  return new Set(rows.map((row) => row.aggregateId));
}

/**
 * How far this band's past pitches got (reply, hold, show) for the Today
 * "What's working" card. Every query is scoped to the band. Read-only.
 */
export async function loadWhatsWorking(db: FunnelDb, artistId: string, zone: string): Promise<WhatsWorking & { truncated: boolean }> {
  const { rows, truncated } = await loadOutcomeRows(db, artistId, zone);
  const unknown = [...new Set(rows.flatMap((row) => (row.opportunityId && !row.heldNow ? [row.opportunityId] : [])))].sort();
  const held = await everHeld(db, artistId, unknown);
  const pitches: FunnelPitch[] = rows.map((row) => ({
    venueType: row.venueType,
    sendWeekday: row.sendWeekday,
    sendHour: row.sendHour,
    replied: row.replied,
    held: row.heldNow || (row.opportunityId !== null && held.has(row.opportunityId)),
    booked: row.booked
  }));
  return { ...whatsWorking(pitches), truncated };
}
