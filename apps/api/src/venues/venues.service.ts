import { randomUUID } from "node:crypto";
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { venueImportRowSchema, type VenueImportInput, type VenueImportResult } from "@storyboard/shared";
import { Prisma } from "../generated/prisma/client";
import { AuditSeverity } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { PrismaService } from "../prisma/prisma.service";
import type { VenuePatchInput } from "./venue-patch.schema";

function venueKey({ name, city }: { name: string; city: string }) {
  return JSON.stringify([name, city].map((value) =>
    value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()
  ));
}

@Injectable()
export class VenuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  list(artistId: string) {
    return this.prisma.client.venue.findMany({
      where: { artistId },
      orderBy: { updatedAt: "desc" }
    });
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
      const venues: Prisma.VenueCreateManyInput[] = [];
      const contacts: Prisma.ContactCreateManyInput[] = [];
      const rows = input.rows.map((value): VenueImportResult["rows"][number] => {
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

        const venueId = randomUUID();
        venues.push({
          id: venueId, artistId, name: row.name, city: row.city,
          region: row.state ?? null, capacity: row.capacity ?? null,
          notes: [
            row.bookingUrl && `Apply URL: ${row.bookingUrl}`,
            row.website && `Website: ${row.website}`,
            row.notes
          ].filter(Boolean).join("\n") || null
        });
        if (row.contactName || row.bookingEmail) {
          contacts.push({
            artistId, venueId,
            fullName: row.contactName ?? `${row.name} booking`,
            contactKind: row.contactKind ?? "venue_staff",
            email: row.bookingEmail ?? null
          });
        }
        return { status: "create" };
      });

      if (!input.dryRun && venues.length) {
        await db.venue.createMany({ data: venues });
        if (contacts.length) await db.contact.createMany({ data: contacts });
        await this.audit.log({
          artistId,
          aggregateType: "Artist",
          aggregateId: artistId,
          action: "venues.imported",
          actorLabel: operator.email,
          actorOperatorId: operator.id,
          metadata: { venueCount: venues.length, contactCount: contacts.length }
        }, db);
      }
      return { rows, createCount: venues.length, contactCount: contacts.length };
    };

    if (input.dryRun) return run(this.prisma.client);
    try {
      // Check for duplicates in the same snapshot as the writes, including parallel imports.
      return await this.prisma.client.$transaction(run, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2034") {
        throw new ConflictException("Venues changed during import. Preview the CSV again.");
      }
      throw error;
    }
  }

  async create(
    artistId: string,
    data: {
      name: string;
      city: string;
      region?: string | null;
      country?: string | null;
      addressLine?: string | null;
      capacity?: number | null;
      notes?: string | null;
      lat?: number | null;
      lng?: number | null;
      driveMinutesFromBase?: number | null;
      fitScore?: number | null;
    },
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    const venue = await this.prisma.client.venue.create({
      data: { artistId, ...data }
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

  async update(
    artistId: string,
    id: string,
    data: VenuePatchInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    await this.get(artistId, id);
    const patchData: Prisma.VenueUncheckedUpdateInput = {};
    if (data.name !== undefined) {
      patchData.name = data.name;
    }
    if (data.city !== undefined) {
      patchData.city = data.city;
    }
    if (data.region !== undefined) {
      patchData.region = data.region;
    }
    if (data.country !== undefined) {
      patchData.country = data.country;
    }
    if (data.addressLine !== undefined) {
      patchData.addressLine = data.addressLine;
    }
    if (data.capacity !== undefined) {
      patchData.capacity = data.capacity;
    }
    if (data.notes !== undefined) {
      patchData.notes = data.notes;
    }
    if (data.lat !== undefined) {
      patchData.lat = data.lat;
    }
    if (data.lng !== undefined) {
      patchData.lng = data.lng;
    }
    if (data.driveMinutesFromBase !== undefined) {
      patchData.driveMinutesFromBase = data.driveMinutesFromBase;
    }
    if (data.fitScore !== undefined) {
      patchData.fitScore = data.fitScore;
    }
    const venue = await this.prisma.client.venue.update({
      where: { id },
      data: patchData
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
    return venue;
  }
}
