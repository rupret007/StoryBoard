import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  buildAdvancePacket,
  dealTaskKey,
  isValidIanaTimeZone,
  paymentReminderSpecs,
  type AdvancePacket,
  type AdvancePacketInput
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { AdvancePacketStatus, DealStatus } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

/** JSONB reorders object keys, so compare packets with keys sorted. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
const samePacket = (saved: unknown, fresh: AdvancePacket) => canonical(saved) === canonical(fresh);

const iso = (date: Date | null) => date?.toISOString() ?? null;
const CHANGED = "The show or deal changed since this draft. Regenerate it and review it again.";

/**
 * Advance packet and payment check-ins for one show. The packet is built
 * from the deal and the show and stays a draft until an owner approves it;
 * approving records the review only. Reminder tasks are for a person to
 * check. Nothing here sends, signs or moves money.
 */
@Injectable()
export class AdvancePacketService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private db() {
    return this.prisma.client as unknown as Db;
  }

  /** Facts for one show, this band only. */
  private async facts(db: Db, artistId: string, eventId: string) {
    const event = await db.bandEvent.findFirst({
      where: { id: eventId, artistId },
      select: {
        id: true, title: true, status: true, timezone: true, startsAt: true, locationName: true, address: true,
        loadInAt: true, soundcheckAt: true, doorsAt: true, setAt: true, curfewAt: true,
        parkingNotes: true, productionNotes: true, hospitalityNotes: true, guestListNotes: true, travelNotes: true,
        stagePlotUrl: true, inputListUrl: true, techRiderUrl: true, hospitalityRiderUrl: true,
        guaranteeMinor: true, depositMinor: true, depositDueAt: true, balanceDueAt: true, cancellationTerms: true, currency: true,
        venue: { select: { id: true, name: true, city: true } },
        contact: { select: { id: true, fullName: true, role: true, artistId: true } },
        artist: { select: { name: true } }
      }
    });
    if (!event) throw new NotFoundException("Show not found");
    const [deal, settings, rules, venueContacts] = await Promise.all([
      db.dealOffer.findFirst({
        where: { artistId, eventId, status: DealStatus.accepted },
        orderBy: [{ acceptedAt: "desc" }, { id: "asc" }],
        select: {
          id: true, currency: true, offerAmountMinor: true, depositMinor: true, depositDueAt: true, balanceDueAt: true, cancellationTerms: true,
          contact: { select: { id: true, fullName: true, role: true, artistId: true } }
        }
      }),
      db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } }),
      db.bandBookingRules.findUnique({ where: { artistId }, select: { setLengthMinutes: true, backlineNotes: true } }),
      event.venue
        ? db.contact.findMany({ where: { artistId, venueId: event.venue.id }, select: { id: true, fullName: true, role: true, artistId: true }, orderBy: { id: "asc" }, take: 20 })
        : Promise.resolve([])
    ]);
    const zone = event.timezone && isValidIanaTimeZone(event.timezone) ? event.timezone
      : settings?.timezone && isValidIanaTimeZone(settings.timezone) ? settings.timezone : "UTC";
    const contacts = new Map<string, { fullName: string; role: string | null }>();
    for (const contact of [...venueContacts, event.contact, deal?.contact]) {
      if (contact && contact.artistId === artistId) contacts.set(contact.id, { fullName: contact.fullName, role: contact.role });
    }
    const hasEventTerms = event.guaranteeMinor !== null || event.depositMinor !== null || event.depositDueAt !== null || event.balanceDueAt !== null;
    const terms: AdvancePacketInput["deal"] = deal
      ? { currency: deal.currency, feeMinor: deal.offerAmountMinor, depositMinor: deal.depositMinor, depositDueAt: iso(deal.depositDueAt), balanceDueAt: iso(deal.balanceDueAt), cancellationTerms: deal.cancellationTerms }
      : hasEventTerms
        ? { currency: event.currency, feeMinor: event.guaranteeMinor, depositMinor: event.depositMinor, depositDueAt: iso(event.depositDueAt), balanceDueAt: iso(event.balanceDueAt), cancellationTerms: event.cancellationTerms }
        : null;
    const input: AdvancePacketInput = {
      bandName: event.artist.name,
      zone,
      event: {
        title: event.title, startsAt: iso(event.startsAt), locationName: event.locationName, address: event.address,
        loadInAt: iso(event.loadInAt), soundcheckAt: iso(event.soundcheckAt), doorsAt: iso(event.doorsAt), setAt: iso(event.setAt), curfewAt: iso(event.curfewAt),
        parkingNotes: event.parkingNotes, productionNotes: event.productionNotes, hospitalityNotes: event.hospitalityNotes,
        guestListNotes: event.guestListNotes, travelNotes: event.travelNotes, stagePlotUrl: event.stagePlotUrl,
        inputListUrl: event.inputListUrl, techRiderUrl: event.techRiderUrl, hospitalityRiderUrl: event.hospitalityRiderUrl
      },
      venue: event.venue ? { name: event.venue.name, city: event.venue.city } : null,
      deal: terms,
      contacts: [...contacts.values()],
      setLengthMinutes: rules?.setLengthMinutes ?? null,
      backlineNotes: rules?.backlineNotes ?? null
    };
    return { event, deal, zone, input, fresh: buildAdvancePacket(input) };
  }

  private view(facts: Awaited<ReturnType<AdvancePacketService["facts"]>>, saved: { status: AdvancePacketStatus; content: Prisma.JsonValue; approvedAt: Date | null; updatedAt: Date } | null) {
    const stale = saved ? !samePacket(saved.content, facts.fresh) : false;
    return {
      event: { id: facts.event.id, title: facts.event.title, cancelled: facts.event.status === "cancelled" },
      packet: saved ? { status: saved.status, approvedAt: iso(saved.approvedAt), updatedAt: saved.updatedAt.toISOString(), content: saved.content as unknown as AdvancePacket, stale } : null,
      preview: facts.fresh,
      reminders: paymentReminderSpecs(facts.event.title, facts.zone, facts.input.deal)
    };
  }

  private assertOpen(facts: Awaited<ReturnType<AdvancePacketService["facts"]>>) {
    if (facts.event.status === "cancelled") throw new BadRequestException("This show is cancelled. Nothing was changed.");
  }

  async get(artistId: string, eventId: string) {
    const db = this.db();
    const facts = await this.facts(db, artistId, eventId);
    const saved = await db.advancePacket.findFirst({ where: { artistId, eventId } });
    return this.view(facts, saved);
  }

  /** Build (or rebuild) the draft. A changed packet goes back to draft; an unchanged approved one stays approved. */
  async generate(artistId: string, eventId: string, actor: Actor) {
    const db = this.db();
    const facts = await this.facts(db, artistId, eventId);
    this.assertOpen(facts);
    const content = facts.fresh as unknown as Prisma.InputJsonValue;
    const existing = await db.advancePacket.findFirst({ where: { artistId, eventId } });
    if (existing && samePacket(existing.content, facts.fresh)) return this.view(facts, existing);
    let saved;
    try {
      saved = existing
        ? await db.advancePacket.update({ where: { id: existing.id }, data: { content, status: AdvancePacketStatus.draft, approvedBy: null, approvedAt: null, generatedBy: actor.actorOperatorId } })
        : await db.advancePacket.create({ data: { artistId, eventId, content, generatedBy: actor.actorOperatorId } });
    } catch (error) {
      if (prismaErrorCode(error) !== "P2002") throw error;
      saved = await db.advancePacket.update({ where: { eventId }, data: { content, status: AdvancePacketStatus.draft, approvedBy: null, approvedAt: null, generatedBy: actor.actorOperatorId } });
    }
    await this.audit.log({
      artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "advance_packet.generated",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
      metadata: { missing: facts.fresh.missing.length, sections: facts.fresh.sections.map((section) => section.key) }
    });
    return this.view(facts, saved);
  }

  /** Owner sign-off on the exact draft on screen. Records the review only; nothing is sent. */
  async approve(artistId: string, eventId: string, expectedUpdatedAt: string, actor: Actor) {
    const db = this.db();
    const facts = await this.facts(db, artistId, eventId);
    this.assertOpen(facts);
    const saved = await db.advancePacket.findFirst({ where: { artistId, eventId } });
    if (!saved) throw new NotFoundException("Generate the advance packet first.");
    if (saved.updatedAt.toISOString() !== expectedUpdatedAt) throw new ConflictException("This draft changed while you were reviewing it. Reload and review it again.");
    if (!samePacket(saved.content, facts.fresh)) throw new ConflictException(CHANGED);
    if (saved.status === AdvancePacketStatus.approved) return this.view(facts, saved);
    const now = new Date();
    const updated = await db.advancePacket.updateMany({
      where: { id: saved.id, artistId, status: AdvancePacketStatus.draft, updatedAt: saved.updatedAt },
      data: { status: AdvancePacketStatus.approved, approvedBy: actor.actorOperatorId, approvedAt: now }
    });
    if (updated.count !== 1) throw new ConflictException("This draft changed while you were reviewing it. Reload and review it again.");
    await this.audit.log({
      artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "advance_packet.approved",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { packetId: saved.id }
    });
    return this.view(facts, await db.advancePacket.findUniqueOrThrow({ where: { id: saved.id } }));
  }

  /** Deposit and balance check-in tasks. Idempotent; open tasks follow date changes, done tasks are left alone. */
  async paymentReminders(artistId: string, eventId: string, actor: Actor) {
    const db = this.db();
    const facts = await this.facts(db, artistId, eventId);
    this.assertOpen(facts);
    const { specs, skipped } = paymentReminderSpecs(facts.event.title, facts.zone, facts.input.deal);
    const tasks = [];
    let changed = 0;
    for (const spec of specs) {
      const sourceKey = facts.deal ? dealTaskKey(facts.deal.id, spec.kind) : `event-payment:${eventId}:${spec.kind}`;
      const dueAt = new Date(spec.dueAt);
      const select = { id: true, title: true, dueAt: true, status: true } as const;
      let task = await db.task.findUnique({ where: { artistId_sourceKey: { artistId, sourceKey } }, select });
      let created = false;
      let updated = false;
      if (!task) {
        try {
          task = await db.task.create({ data: { artistId, eventId, title: spec.title, sourceKey, dueAt }, select });
          created = true;
        } catch (error) {
          if (prismaErrorCode(error) !== "P2002") throw error;
          task = await db.task.findUniqueOrThrow({ where: { artistId_sourceKey: { artistId, sourceKey } }, select });
        }
      } else if (task.status !== "done" && (task.title !== spec.title || task.dueAt?.getTime() !== dueAt.getTime())) {
        task = await db.task.update({ where: { id: task.id }, data: { title: spec.title, dueAt }, select });
        updated = true;
      }
      if (created || updated) changed += 1;
      tasks.push({ kind: spec.kind, taskId: task.id, title: task.title, dueAt: iso(task.dueAt), status: task.status, created, updated });
    }
    if (changed) {
      await this.audit.log({
        artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "advance_packet.payment_reminders",
        actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
        metadata: { kinds: tasks.filter((task) => task.created || task.updated).map((task) => task.kind) }
      });
    }
    return { tasks, skipped };
  }
}
