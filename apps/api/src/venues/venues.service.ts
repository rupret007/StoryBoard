import { venueResearch } from "./venue-research";
import { createHash, randomUUID } from "node:crypto";
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { isBookingOptedOut, programmingWindow, type VenueDoNotContactInput, suggestNextContact, venueImportRowSchema, type VenueImportInput, type VenueImportResult } from "@storyboard/shared";
import { Prisma, type Venue } from "../generated/prisma/client";
import { AuditSeverity } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { PrismaService } from "../prisma/prisma.service";
import { venueContactHistory, venueTimeZone } from "./venue-contact-history";
import type { VenueCreateInput, VenuePatchInput } from "./venue-patch.schema";

type ImportRowResult = VenueImportResult["rows"][number];
type PlannedRow = Exclude<ImportRowResult, { status: "create" }> | (
  Extract<ImportRowResult, { status: "create" }> & {
    venue: Pick<Prisma.VenueCreateManyInput, "name" | "city" | "region" | "capacity" | "notes">;
  }
);
const importConflictMessage = "The import plan changed. Preview the CSV again.";

function venueKey({ name, city }: { name: string; city: string }) {
  return JSON.stringify([name, city].map((value) =>
    value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()
  ));
}

// DTO fields are strict and Prisma treats absent and undefined fields identically.
function venueFields(data: VenuePatchInput) {
  const { nextContactAt, ...fields } = data;
  return {
    ...fields,
    ...(nextContactAt !== undefined && { nextContactAt: nextContactAt ? new Date(nextContactAt) : null })
  } as Omit<Prisma.VenueUncheckedCreateInput, "artistId" | "name" | "city"> & { name?: string; city?: string };
}

function venueScheduleStatus(
  venue: Pick<Venue, "programmingMonths" | "doNotContact" | "nextContactAt">,
  now: Date,
  zone: string
) {
  return {
    window: programmingWindow(venue.programmingMonths ?? [], now, zone),
    contactDue: !venue.doNotContact && venue.nextContactAt != null && venue.nextContactAt <= now
  };
}

@Injectable()
export class VenuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  async list(artistId: string) {
    const db = this.prisma.client;
    const venues = await db.venue.findMany({ where: { artistId }, orderBy: { updatedAt: "desc" } });
    const zone = venues.some((venue) => venue.programmingMonths?.length) ? await venueTimeZone(db, artistId) : "UTC";
    const now = new Date();
    return venues.map((venue) => ({ ...venue, ...venueScheduleStatus(venue, now, zone) }));
  }

  async suggestContact(artistId: string, venue: { id: string; programmingMonths: number[]; doNotContact?: boolean }, bookingEmail: string | null) {
    if (venue.doNotContact) return null;
    const db = this.prisma.client;
    const [zone, history, opportunity, recipient, optOuts] = await Promise.all([
      venueTimeZone(db, artistId),
      venueContactHistory(db, artistId, [venue.id]),
      db.bookingOpportunity.findFirst({
        where: { artistId, venueId: venue.id }, orderBy: { updatedAt: "desc" }, select: { stage: true, updatedAt: true }
      }),
      db.bookingCampaignRecipient.findFirst({
        where: { campaign: { artistId }, prospect: { artistId, venueId: venue.id },
          status: { in: ["sent", "replied", "declined", "booked"] } },
        orderBy: { updatedAt: "desc" }, select: { status: true, updatedAt: true }
      }),
      bookingEmail ? db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } }) : []
    ]);
    if (bookingEmail && isBookingOptedOut(bookingEmail, optOuts)) return null;
    const outcome = recipient && (!opportunity || recipient.updatedAt >= opportunity.updatedAt) ? recipient.status : null;
    const stage = outcome === "declined" ? "declined" : outcome === "booked" ? "confirmed" : opportunity?.stage;
    const now = new Date();
    return suggestNextContact({
      lastContactedAt: history.get(venue.id) ?? null, stage: stage ?? null,
      window: programmingWindow(venue.programmingMonths, now, zone), now
    });
  }

  research(artistId: string) {
    return venueResearch(this.prisma.client, artistId);
  }

  async get(artistId: string, id: string) {
    const venue = await this.prisma.client.venue.findFirst({
      where: { id, artistId }
    });
    if (!venue) {
      throw new NotFoundException("Venue not found");
    }
    return venue;
  }

  async importRows(artistId: string, input: VenueImportInput, operator: RequestOperator) {
    const run = async (db: Prisma.TransactionClient): Promise<VenueImportResult> => {
      const existing = new Set((await db.venue.findMany({
        where: { artistId },
        select: { name: true, city: true }
      })).map(venueKey));
      const seen = new Set<string>();
      const plan = input.rows.map((value): PlannedRow => {
        const parsed = venueImportRowSchema.safeParse(value);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const field = issue?.path.join(".");
          return {
            status: "invalid",
            reason: issue ? [field, issue.message].filter(Boolean).join(": ") : "Invalid venue row"
          };
        }

        const row = parsed.data;
        const key = venueKey(row);
        if (existing.has(key)) return { status: "skip_duplicate", reason: "Already in this band’s venues" };
        if (seen.has(key)) return { status: "skip_duplicate", reason: "Matches an earlier row in this CSV" };
        seen.add(key);

        return {
          status: "create",
          venue: {
            name: row.name, city: row.city, region: row.state ?? null, capacity: row.capacity ?? null,
            notes: [
              row.bookingUrl && `Apply URL: ${row.bookingUrl}`,
              row.website && `Website: ${row.website}`,
              row.notes
            ].filter(Boolean).join("\n") || null
          },
          contact: row.contactName || row.bookingEmail ? {
            fullName: row.contactName ?? `${row.name} booking`,
            contactKind: row.contactKind ?? "venue_staff",
            email: row.bookingEmail ?? null
          } : null
        };
      });

      // Include the workspace, every row's disposition, and all values to be written.
      const planHash = createHash("sha256").update(JSON.stringify([artistId, plan])).digest("hex");
      if (!input.dryRun && input.expectedPlanHash !== planHash) {
        throw new ConflictException(importConflictMessage);
      }

      const creates = plan.filter((row) => row.status === "create");
      const createCount = creates.length;
      const contactCount = creates.filter((row) => row.contact !== null).length;
      if (!input.dryRun && createCount) {
        const venues: Prisma.VenueCreateManyInput[] = [];
        const contacts: Prisma.ContactCreateManyInput[] = [];
        for (const { venue, contact } of creates) {
          const id = randomUUID();
          venues.push({ ...venue, id, artistId });
          if (contact) contacts.push({ ...contact, venueId: id, artistId });
        }
        await db.venue.createMany({ data: venues });
        if (contacts.length) await db.contact.createMany({ data: contacts });
        await this.audit.log({
          artistId,
          aggregateType: "Artist",
          aggregateId: artistId,
          action: "venues.imported",
          actorLabel: operator.email,
          actorOperatorId: operator.id,
          metadata: { venueCount: createCount, contactCount }
        }, db);
      }
      return {
        planHash, createCount, contactCount,
        rows: plan.map((row) => row.status === "create" ? { status: row.status, contact: row.contact } : row)
      };
    };

    if (input.dryRun) return run(this.prisma.client);
    try {
      // Check for duplicates in the same snapshot as the writes, including parallel imports.
      return await this.prisma.client.$transaction(run, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2034") {
        throw new ConflictException(importConflictMessage);
      }
      throw error;
    }
  }

  async create(
    artistId: string,
    data: VenueCreateInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    const venue = await this.prisma.client.venue.create({
      data: { artistId, name: data.name, city: data.city, ...venueFields(data) }
    });
    await this.audit.log({
      artistId,
      aggregateType: "Venue",
      aggregateId: venue.id,
      action: "venue.created",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: { name: venue.name, city: venue.city }
    });
    return venue;
  }

  /**
   * Mark or clear do not contact for one of this band's venues. Marking needs a
   * reason; the controller lets only an owner clear it. Every outbound path
   * refuses this venue while the flag is set.
   */
  async setDoNotContact(
    artistId: string,
    id: string,
    input: VenueDoNotContactInput,
    actorLabel: string,
    actorOperatorId: string
  ) {
    return this.prisma.client.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Venue" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
      if (!locked.length) throw new NotFoundException("Venue not found");
      const before = await tx.venue.findFirstOrThrow({ where: { id, artistId }, select: { doNotContact: true } });
      const venue = await tx.venue.update({
        where: { id, artistId },
        data: input.doNotContact
          ? { doNotContact: true, doNotContactReason: input.reason ?? null, doNotContactAt: new Date() }
          : { doNotContact: false, doNotContactReason: null, doNotContactAt: null }
      });
      if (before.doNotContact !== venue.doNotContact || input.doNotContact) {
        await this.audit.log({
          artistId,
          severity: AuditSeverity.warning,
          aggregateType: "Venue",
          aggregateId: venue.id,
          action: input.doNotContact ? "venue.do_not_contact_set" : "venue.do_not_contact_cleared",
          actorLabel,
          actorOperatorId,
          metadata: { reason: venue.doNotContactReason }
        }, tx);
      }
      return venue;
    });
  }

  async update(
    artistId: string,
    id: string,
    data: VenuePatchInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    await this.get(artistId, id);
    const db = this.prisma.client;
    const updatesSchedule = data.programmingMonths !== undefined || data.nextContactAt !== undefined;
    const zone = updatesSchedule ? await venueTimeZone(db, artistId) : "UTC";
    const venue = await db.venue.update({
      where: { id, artistId },
      data: venueFields(data)
    });
    await this.audit.log({
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "Venue",
      aggregateId: venue.id,
      action: "venue.updated",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: data as Record<string, unknown>
    });
    return updatesSchedule ? { ...venue, ...venueScheduleStatus(venue, new Date(), zone) } : venue;
  }
}
