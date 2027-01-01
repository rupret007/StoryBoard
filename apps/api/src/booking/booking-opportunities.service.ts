import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { BOOKING_STAGE_STALE_MESSAGE, isValidIanaTimeZone, nextBookingStages } from "@storyboard/shared";
import { createHash } from "node:crypto";
import { type BandEvent, Prisma } from "../generated/prisma/client";
import { BookingStage } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { queueShowCalendarApproval } from "../operations/calendar-approval";
import { prepareShowPromotionIfReady } from "../operations/prepare-show-promotion";
import { dateOnly, eventLocalDate } from "../operations/member-unavailability";
import { assertShowDateReviewed, opportunityDateConflicts, opportunityDatesConflicts } from "./opportunity-conflicts";
import { isAbortedSerialization, isUniqueConstraintViolation, replayAfterShowSave, saveShowOnce } from "../lib/aborted-serialization";
import { PrismaService } from "../prisma/prisma.service";
import { anotherShowThatDay } from "./booking-pipeline-actions";
import { linkPitch } from "./pitch-booking";
import { bookedDetails, finishBooking } from "./booked-checklist";
import { assertVenueHoldCanConfirm } from "./venue-hold-review";
import type {
  BookedOpportunityInput,
  BookingOpportunityCreateInput,
  BookingOpportunityPatchInput,
  BookingOpportunityStageInput
} from "./booking-opportunity.schema";

/** Same window `defaultEventDurationMs` uses so Calendar logistics has an end. */
const DEFAULT_SHOW_DURATION_MS = 2 * 60 * 60 * 1000;

/** Two taps can also race to create the same linked show. The replay finds the one that won. */
function isBookingReplay(error: unknown) {
  return isAbortedSerialization(error) || isUniqueConstraintViolation(error);
}
export const BOOKING_REPLAY = { canReplay: isBookingReplay, queueFrom: 2 };

type BookingTerms = Omit<BookedOpportunityInput, "feeMinor"> & { feeMinor?: number | null | undefined };

function bookingTermsHash(input: BookingTerms, productionNotes: string | null) {
  // Keep the submission distinct from older production notes and the generated set-length line.
  // Only the digest goes in the audit. Conflict acknowledgement isn't a show term.
  const { date, feeMinor, currency, loadInTime, setLengthMinutes, notes } = input;
  return createHash("sha256").update(JSON.stringify({
    date, feeMinor, currency, loadInTime, setLengthMinutes, notes, productionNotes
  })).digest("hex");
}

function loadInAt(day: string, time: string) {
  return new Date(time.length === 5 ? `${day}T${time}:00Z` : time);
}

function matchesBookedShow(input: BookingTerms, targetDate: Date | null, event: BandEvent, metadata: Prisma.JsonValue) {
  // Older confirmations have no record of which lines the bandmate submitted.
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
      metadata.eventId !== event.id || metadata.termsHash !== bookingTermsHash(input, event.productionNotes)) return false;
  const day = eventLocalDate(event) ?? (targetDate && dateOnly(targetDate));
  if (!day || event.status !== "confirmed") return false;
  const sameDate = input.date.length === 10 ? input.date === day : Date.parse(input.date) === event.startsAt?.getTime();
  if (!sameDate) return false;
  if (input.feeMinor !== undefined && input.feeMinor !== event.guaranteeMinor) return false;
  if (input.currency && input.currency !== event.currency) return false;
  return !input.loadInTime || loadInAt(day, input.loadInTime).getTime() === event.loadInAt?.getTime();
}

async function bandShowTimezone(tx: Prisma.TransactionClient, artistId: string) {
  const settings = await tx.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
  return settings?.timezone && isValidIanaTimeZone(settings.timezone) ? settings.timezone : "UTC";
}

@Injectable()
export class BookingOpportunitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService
  ) {}

  list(artistId: string) {
    return this.prisma.client.bookingOpportunity.findMany({
      where: { artistId },
      include: {
        venue: true,
        ...bookedDetails(artistId),
        campaignRecipients: {
          where: { campaign: { artistId } },
          select: { id: true },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          take: 1
        }
      },
      orderBy: { updatedAt: "desc" }
    });
  }

  async get(artistId: string, id: string) {
    const row = await this.prisma.client.bookingOpportunity.findFirst({
      where: { id, artistId },
      include: { venue: true, ...bookedDetails(artistId) }
    });
    if (!row) {
      throw new NotFoundException("Booking opportunity not found");
    }
    return row;
  }

  async previewConflicts(artistId: string, input: { date: string; excludeOpportunityId?: string }) {
    return { date: input.date, conflicts: await opportunityDateConflicts(this.prisma.client, artistId, input) };
  }

  async conflicts(artistId: string, id: string) {
    const row = await this.get(artistId, id);
    return row.targetDate
      ? this.previewConflicts(artistId, { date: dateOnly(row.targetDate), excludeOpportunityId: id })
      : { date: null, conflicts: [] };
  }

  async batchConflicts(artistId: string, ids: string[]) {
    const rows = await this.prisma.client.bookingOpportunity.findMany({
      where: { artistId, id: { in: ids } },
      select: { id: true, targetDate: true }
    });
    const dated = rows.flatMap(({ id, targetDate }) => targetDate ? [{ date: dateOnly(targetDate), excludeOpportunityId: id }] : []);
    const conflicts = await opportunityDatesConflicts(this.prisma.client, artistId, dated);
    const byId = new Map(dated.map(({ excludeOpportunityId }, index) => [excludeOpportunityId, conflicts[index]]));
    return Object.fromEntries(rows.map(({ id, targetDate }) => [id, {
      date: targetDate ? dateOnly(targetDate) : null,
      conflicts: byId.get(id) ?? []
    }]));
  }

  private async assertVenueBelongsToArtist(
    artistId: string,
    venueId: string
  ): Promise<void> {
    const venue = await this.prisma.client.venue.findFirst({
      where: { id: venueId, artistId },
      select: { id: true }
    });
    if (!venue) {
      throw new NotFoundException("Venue not found");
    }
  }

  async create(
    artistId: string,
    data: BookingOpportunityCreateInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    if (data.venueId != null) {
      await this.assertVenueBelongsToArtist(artistId, data.venueId);
    }
    const row = await this.prisma.client.bookingOpportunity.create({
      data: {
        artistId,
        title: data.title,
        venueId: data.venueId ?? null,
        stage: data.stage ?? BookingStage.target,
        targetDate: data.targetDate ? new Date(data.targetDate) : null,
        marketNotes: data.marketNotes ?? null
      },
      include: { venue: true }
    });
    await this.audit.log({
      artistId,
      aggregateType: "BookingOpportunity",
      aggregateId: row.id,
      action: "booking.created",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: { title: row.title, stage: row.stage }
    });
    return row;
  }

  async updateStage(
    artistId: string,
    id: string,
    input: BookingOpportunityStageInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null,
    onConfirmed?: (newlyConfirmed: boolean) => void
  ) {
    const expectedVersion = new Date(input.expectedUpdatedAt);
    if (!Number.isFinite(expectedVersion.getTime())) {
      throw new BadRequestException("A valid opportunity version is required");
    }
    const confirming = input.stage === BookingStage.confirmed;
    const { updated, changed, eventId } = await this.stageTransaction(confirming, async (tx) => {
      const existing = await this.loadForStage(tx, artistId, id);
      if (existing.updatedAt.getTime() !== expectedVersion.getTime()) {
        throw new ConflictException(BOOKING_STAGE_STALE_MESSAGE);
      }
      if (existing.stage === input.stage) return { updated: existing, changed: false };
      if (!nextBookingStages(existing.stage).includes(input.stage)) throw new BadRequestException("Invalid booking stage transition");
      const linked = input.stage === "confirmed" ? await this.linkedEvent(tx, artistId, id) : undefined;
      const eventDay = linked && linked.status !== "cancelled" ? eventLocalDate(linked) : null;
      const day = eventDay ?? (existing.targetDate && dateOnly(existing.targetDate));
      const acknowledgedConflicts = day && (input.stage === "hold" || input.stage === "confirmed")
        ? await assertShowDateReviewed(tx, artistId, { date: day, excludeOpportunityId: id }, input.acknowledgeConflicts) : [];
      const actor = { actorLabel: actorLabel ?? null, actorOperatorId: actorOperatorId ?? null };
      const event = await this.applyStage(tx, existing, input.stage, actor, undefined, linked, acknowledgedConflicts, day) ?? linked;
      if (event && this.approvals) await queueShowCalendarApproval(tx, this.approvals, artistId, event, actor);
      const updated = await tx.bookingOpportunity.findFirstOrThrow({ where: { id, artistId }, include: { venue: true } });
      return { updated, changed: true, eventId: event?.id };
    });
    if (changed) onConfirmed?.(confirming);
    if (confirming) {
      await prepareShowPromotionIfReady(this.prisma, this.approvals, this.audit, artistId, eventId, actorOperatorId, actorLabel);
    }
    return updated;
  }

  async confirmPitch(
    artistId: string, campaignId: string, recipientId: string,
    input: { date: string; timezone: string; acknowledgeConflicts?: boolean | undefined },
    actor: { actorLabel: string; actorOperatorId: string }
  ) {
    const result = await saveShowOnce(this.prisma.client, artistId, async (tx) => {
      const { opportunityId, venue, status } = await linkPitch(tx, artistId, campaignId, recipientId);
      const linked = await this.linkedEvent(tx, artistId, opportunityId);
      if (linked && (linked.type !== "gig" || (linked.venueId && linked.venueId !== venue.id))) {
        throw new ConflictException("Check the linked show and venue before confirming.");
      }
      if (status === "booked" || linked?.status === "confirmed") {
        if (status === "booked" && linked?.status === "confirmed" && linked.venueId === venue.id &&
            linked.startsAt?.getTime() === Date.parse(input.date) && linked.timezone === input.timezone) {
          return { eventId: linked.id, confirmedOpportunityId: null };
        }
        throw new ConflictException("This booking has changed. Check its details in Shows.");
      }
      if (Date.parse(input.date) <= Date.now()) throw new BadRequestException("Choose an upcoming show date and time.");
      let newlyConfirmed = false;
      const { event } = await this.bookedWithin(tx, artistId, opportunityId, input, actor,
        (value) => { newlyConfirmed = value; },
        { recipientId, timezone: input.timezone, venue });
      await this.audit.log({
        artistId, ...actor, aggregateType: "BookingCampaignRecipient", aggregateId: recipientId,
        action: "booking_campaign_recipient.booked",
        metadata: { from: status, to: "booked", campaignId, opportunityId, eventId: event.id }
      }, tx);
      return { eventId: event.id, confirmedOpportunityId: newlyConfirmed ? opportunityId : null };
    }, BOOKING_REPLAY);
    await this.preparePromotion(artistId, result.eventId, actor.actorOperatorId, actor.actorLabel);
    return result;
  }

  async booked(
    artistId: string, id: string, input: BookedOpportunityInput, actorLabel: string, actorOperatorId: string,
    onConfirmed?: (newlyConfirmed: boolean) => void
  ) {
    const booked = await saveShowOnce(this.prisma.client, artistId,
      (tx) => this.bookedWithin(tx, artistId, id, input, { actorLabel, actorOperatorId }, onConfirmed), BOOKING_REPLAY);
    await this.preparePromotion(artistId, booked.event?.id, actorOperatorId, actorLabel);
    return booked;
  }

  /**
   * "Booked it" inside the caller's serializable transaction (used when a deal
   * is accepted). The original operator can retry. Another bandmate's
   * confirmation must agree with the show that won the race.
   */
  async bookedWithin(
    tx: Prisma.TransactionClient, artistId: string, id: string,
    input: BookingTerms,
    actor: { actorLabel: string; actorOperatorId: string },
    onConfirmed?: (newlyConfirmed: boolean) => void,
    pitch?: { recipientId: string; timezone: string; venue: { id: string; name: string } }
  ) {
    const existing = await this.loadForStage(tx, artistId, id);
    const prior = await tx.auditEvent.findFirst({
      where: { artistId, aggregateType: "BookingOpportunity", aggregateId: id, action: "booking.booked" },
      select: { actorOperatorId: true, metadata: true }
    });
    if (pitch && prior) throw new ConflictException("This booking has changed. Check its details in Shows.");
    onConfirmed?.(!prior && existing.stage !== BookingStage.confirmed);
    if (!prior) {
      const linked = await this.linkedEvent(tx, artistId, id);
      if (linked && (linked.status === "completed" || linked.status === "cancelled")) {
        throw new ConflictException("The linked show is already completed or cancelled");
      }
      const dateOnlyInput = input.date.length === 10;
      const targetDate = new Date(dateOnlyInput ? `${input.date}T12:00:00.000Z` : input.date);
      const recordedZone = pitch?.timezone ?? linked?.timezone?.trim();
      const timezone = dateOnlyInput ? undefined : recordedZone && isValidIanaTimeZone(recordedZone)
        ? recordedZone : await bandShowTimezone(tx, artistId);
      // Review the show's local day: the saved timezone for a timed show, the entered day for a date-only one.
      const day = timezone ? eventLocalDate({ startsAt: targetDate, timezone })! : input.date.slice(0, 10);
      const linkedDay = dateOnlyInput && linked ? eventLocalDate(linked) : null;
      if (linkedDay && linkedDay !== day) {
        throw new ConflictException("Update the linked show's date and time before confirming a different day");
      }
      const recordedStart = dateOnlyInput ? linked?.startsAt ?? null : null;
      if (await anotherShowThatDay(tx, artistId, existing, day)) {
        throw new ConflictException("Another show is already booked that day");
      }
      const acknowledgedConflicts = await assertShowDateReviewed(tx, artistId, { date: day, excludeOpportunityId: id }, input.acknowledgeConflicts);
      const terms = {
        ...(input.feeMinor !== undefined && { proposedFeeMinor: input.feeMinor }),
        ...(input.currency && { proposedCurrency: input.currency })
      };
      const currency = input.currency ?? linked?.currency ?? existing.proposedCurrency;
      const productionNotes = [linked?.productionNotes, input.notes,
        input.setLengthMinutes && `Set length: ${input.setLengthMinutes} minutes`].filter(Boolean).join("\n");
      const recordedEnd = linked?.endsAt;
      const eventInput = {
        // A day on the opportunity anchors the checklist. Show times stay on the linked event.
        startsAt: dateOnlyInput ? recordedStart : targetDate,
        ...(timezone && {
          endsAt: recordedEnd && recordedEnd <= targetDate ? null : recordedEnd ?? (pitch ? null : new Date(+targetDate + DEFAULT_SHOW_DURATION_MS)),
          timezone
        }),
        ...(pitch && { venueId: pitch.venue.id, locationName: pitch.venue.name }),
        // Keep proposed payment terms separate until a guarantee is agreed.
        ...(!pitch && { guaranteeMinor: input.feeMinor !== undefined ? input.feeMinor : linked?.guaranteeMinor ?? existing.proposedFeeMinor }),
        ...(currency && { currency }),
        ...(input.loadInTime && { loadInAt: loadInAt(day, input.loadInTime) }),
        ...(productionNotes && { productionNotes })
      };
      const newEvent = await this.applyStage(tx, existing, BookingStage.confirmed, actor,
        { opportunity: { targetDate: pitch ? new Date(`${day}T12:00:00Z`) : targetDate, ...terms }, event: eventInput }, linked, acknowledgedConflicts, day);
      const event = linked ? await tx.bandEvent.update({
        where: { id: linked.id, artistId }, data: { ...eventInput, status: "confirmed" }
      }) : newEvent;
      if (!event) throw new NotFoundException("Linked event not found");
      if (this.approvals && (!dateOnlyInput || recordedStart)) {
        await queueShowCalendarApproval(tx, this.approvals, artistId, event, actor);
      }
      await finishBooking(tx, this.audit, existing, {
        id: event.id, startsAt: new Date(day), termsHash: bookingTermsHash(input, event.productionNotes)
      }, actor, acknowledgedConflicts, pitch?.recipientId);
    }
    const opportunity = await tx.bookingOpportunity.findFirstOrThrow({
      where: { id, artistId }, include: { venue: true, ...bookedDetails(artistId) }
    });
    const event = await this.linkedEvent(tx, artistId, id);
    if (!event) throw new NotFoundException("Linked event not found");
    if (prior && prior.actorOperatorId !== actor.actorOperatorId && !matchesBookedShow(input, opportunity.targetDate, event, prior.metadata)) {
      throw new ConflictException("This booking has changed. Check its details in Shows.");
    }
    return { opportunity, event, tasks: opportunity.tasks };
  }

  private async preparePromotion(artistId: string, eventId: string | undefined, actorOperatorId: string, actorLabel: string) {
    await replayAfterShowSave(() => prepareShowPromotionIfReady(
      this.prisma, this.approvals, this.audit, artistId, eventId, actorOperatorId, actorLabel, { rethrowSerializationAbort: true }
    ));
  }

  private async stageTransaction<T>(confirming: boolean, run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      // A newly linked gig needs fresh review here. Only replay serialization aborts.
      if (confirming) return await saveShowOnce(this.prisma.client, null, run, { queueFrom: 2 });
      return await this.prisma.client.$transaction(run, { isolationLevel: "Serializable" });
    } catch (error) {
      if (isAbortedSerialization(error) || isUniqueConstraintViolation(error)) {
        throw new ConflictException(BOOKING_STAGE_STALE_MESSAGE);
      }
      throw error;
    }
  }

  private async loadForStage(tx: Prisma.TransactionClient, artistId: string, id: string) {
    const existing = await tx.bookingOpportunity.findFirst({ where: { id, artistId }, include: { venue: true } });
    if (!existing) throw new NotFoundException("Booking opportunity not found");
    return existing;
  }

  private async linkedEvent(tx: Prisma.TransactionClient, artistId: string, id: string) {
    const event = await tx.bandEvent.findUnique({ where: { opportunityId: id, artistId } });
    if (event && event.artistId !== artistId) throw new NotFoundException("Linked event not found");
    return event;
  }

  private async applyStage(
    tx: Prisma.TransactionClient, existing: Awaited<ReturnType<BookingOpportunitiesService["loadForStage"]>>,
    stage: BookingStage, actor: { actorLabel: string | null; actorOperatorId: string | null },
    booked?: { opportunity: Prisma.BookingOpportunityUpdateManyMutationInput; event: Partial<Prisma.BandEventCreateManyInput> },
    linked?: Awaited<ReturnType<BookingOpportunitiesService["linkedEvent"]>>,
    acknowledgedConflicts: string[] = [],
    showDay?: string | null
  ) {
    const { id, artistId, updatedAt } = existing;
    const changed = existing.stage !== stage;
    if (!changed && !booked) return;
    if (changed && !nextBookingStages(existing.stage).includes(stage)) {
      throw new BadRequestException("Invalid booking stage transition");
    }
    // Review venue-hold evidence for the day being confirmed (a date-only Booked it has no start time).
    const reviewedDay = showDay ?? (existing.targetDate ? dateOnly(existing.targetDate) : null);
    if (stage === BookingStage.confirmed && reviewedDay) {
      await assertVenueHoldCanConfirm(tx, artistId, existing, reviewedDay);
    }
    const updated = await tx.bookingOpportunity.updateMany({
      where: { id, artistId, updatedAt, stage: existing.stage },
      data: { ...booked?.opportunity, stage, updatedAt: new Date(Math.max(Date.now(), updatedAt.getTime() + 1)) }
    });
    if (updated.count !== 1) throw new ConflictException(BOOKING_STAGE_STALE_MESSAGE);

    let event;
    const existingEvent = stage === BookingStage.confirmed
      ? (linked === undefined ? await this.linkedEvent(tx, artistId, id) : linked) : null;
    if (stage === BookingStage.confirmed && !existingEvent) {
      event = await tx.bandEvent.create({ data: {
        startsAt: existing.targetDate, ...booked?.event,
        artistId, opportunityId: id, venueId: existing.venueId, type: "gig", status: "confirmed",
        title: existing.title, locationName: existing.venue?.name ?? null
      } });
    } else if (!booked && existingEvent && existingEvent.type === "gig" &&
        (existingEvent.status === "draft" || existingEvent.status === "hold")) {
      event = await tx.bandEvent.update({ where: { id: existingEvent.id, artistId }, data: { status: "confirmed" } });
    }
    if (event) await this.audit.log({
      artistId, aggregateType: "BandEvent", aggregateId: event.id,
      action: "event.confirmed_from_opportunity", ...actor, metadata: { opportunityId: id }
    }, tx);
    if (changed) await this.audit.log({
      artistId, aggregateType: "BookingOpportunity", aggregateId: id,
      action: "booking.stage_changed", ...actor, actorOperatorId: actor.actorOperatorId ?? null,
      metadata: { from: existing.stage, to: stage, expectedUpdatedAt: updatedAt.toISOString(), ...(acknowledgedConflicts.length && { acknowledgedConflicts }) }
    }, tx);
    return event;
  }

  async patch(
    artistId: string,
    id: string,
    data: BookingOpportunityPatchInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    await this.get(artistId, id);
    if (data.venueId != null) {
      await this.assertVenueBelongsToArtist(artistId, data.venueId);
    }
    const patchData: Prisma.BookingOpportunityUncheckedUpdateInput = {};
    if (data.title !== undefined) {
      patchData.title = data.title;
    }
    if (data.venueId !== undefined) {
      patchData.venueId = data.venueId;
    }
    if (data.marketNotes !== undefined) {
      patchData.marketNotes = data.marketNotes;
    }
    if (data.targetDate !== undefined) {
      patchData.targetDate = data.targetDate
        ? new Date(data.targetDate)
        : null;
    }
    const row = await this.prisma.client.bookingOpportunity.update({
      where: { id },
      data: patchData,
      include: { venue: true }
    });
    await this.audit.log({
      artistId,
      aggregateType: "BookingOpportunity",
      aggregateId: row.id,
      action: "booking.updated",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: data as Record<string, unknown>
    });
    return row;
  }
}
