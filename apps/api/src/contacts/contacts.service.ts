import { randomUUID } from "node:crypto";
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  contactImportRowSchema,
  type ContactImportRow,
  type CsvImportEnvelope,
  type CsvImportResult
} from "@storyboard/shared";
import { Prisma } from "../generated/prisma/client";
import { ContactKind } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { csvImportConflictMessage, csvImportPlanHash, normalizeImportKey } from "../common/csv-import";
import { PrismaService } from "../prisma/prisma.service";
import type {
  ContactCreateInput,
  ContactPatchInput
} from "./contact-patch.schema";

function contactKey(row: { email?: string | null | undefined; fullName: string; venueId?: string | null }) {
  if (row.email?.trim()) return `email:${normalizeImportKey(row.email)}`;
  return `name:${normalizeImportKey(row.fullName)}:${row.venueId ?? ""}`;
}

function venueLookupKey(name: string, city: string) {
  return JSON.stringify([name, city].map(normalizeImportKey));
}

@Injectable()
export class ContactsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  list(artistId: string) {
    return this.prisma.client.contact.findMany({
      where: { artistId },
      include: { venue: true },
      orderBy: { updatedAt: "desc" }
    });
  }

  async get(artistId: string, id: string) {
    const row = await this.prisma.client.contact.findFirst({
      where: { id, artistId },
      include: { venue: true }
    });
    if (!row) {
      throw new NotFoundException("Contact not found");
    }
    return row;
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

  async importRows(artistId: string, input: CsvImportEnvelope, operator: RequestOperator): Promise<CsvImportResult> {
    const run = async (db: Prisma.TransactionClient): Promise<CsvImportResult> => {
      const [existingContacts, venues] = await Promise.all([
        db.contact.findMany({
          where: { artistId },
          select: { fullName: true, email: true, venueId: true }
        }),
        db.venue.findMany({
          where: { artistId },
          select: { id: true, name: true, city: true }
        })
      ]);
      const existing = new Set(existingContacts.map(contactKey));
      const venueIds = new Map(venues.map((venue) => [venueLookupKey(venue.name, venue.city), venue.id]));
      const seen = new Set<string>();
      const plan = (input.rows ?? []).map((value) => {
        const parsed = contactImportRowSchema.safeParse(value);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const field = issue?.path.join(".");
          return {
            status: "invalid" as const,
            reason: issue ? [field, issue.message].filter(Boolean).join(": ") : "Invalid contact row"
          };
        }
        const row = parsed.data;
        let venueId: string | null = null;
        if (row.venueName && row.venueCity) {
          venueId = venueIds.get(venueLookupKey(row.venueName, row.venueCity)) ?? null;
          if (!venueId) return { status: "invalid" as const, reason: "venueName: No matching venue in this band" };
        }
        const key = contactKey({ email: row.email, fullName: row.fullName, venueId });
        if (existing.has(key)) return { status: "skip_duplicate" as const, reason: "Already in this band's contacts" };
        if (seen.has(key)) return { status: "skip_duplicate" as const, reason: "Matches an earlier row in this CSV" };
        seen.add(key);
        return { status: "create" as const, row, venueId };
      });

      const planHash = csvImportPlanHash(artistId, plan);
      if (!input.dryRun && input.expectedPlanHash !== planHash) {
        throw new ConflictException(csvImportConflictMessage);
      }
      const creates = plan.filter((row): row is { status: "create"; row: ContactImportRow; venueId: string | null } => row.status === "create");
      if (!input.dryRun && creates.length) {
        await db.contact.createMany({
          data: creates.map(({ row, venueId }) => ({
            id: randomUUID(),
            artistId,
            fullName: row.fullName,
            email: row.email ?? null,
            phone: row.phone ?? null,
            role: row.role ?? null,
            contactKind: (row.contactKind ?? "general") as ContactKind,
            notes: row.notes ?? null,
            venueId
          }))
        });
        await this.audit.log({
          artistId,
          aggregateType: "Artist",
          aggregateId: artistId,
          action: "contacts.imported",
          actorLabel: operator.email,
          actorOperatorId: operator.id,
          metadata: { contactCount: creates.length }
        }, db);
      }
      return {
        planHash,
        createCount: creates.length,
        rows: plan.map((row) => row.status === "create" ? { status: "create" as const } : row)
      };
    };

    if (input.dryRun) return run(this.prisma.client);
    try {
      return await this.prisma.client.$transaction(run, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2034") {
        throw new ConflictException(csvImportConflictMessage);
      }
      throw error;
    }
  }

  async create(
    artistId: string,
    data: ContactCreateInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    if (data.venueId != null) {
      await this.assertVenueBelongsToArtist(artistId, data.venueId);
    }
    const row = await this.prisma.client.contact.create({
      data: {
        artistId,
        fullName: data.fullName,
        contactKind: data.contactKind ?? ContactKind.general,
        role: data.role ?? null,
        email: data.email ?? null,
        phone: data.phone ?? null,
        notes: data.notes ?? null,
        venueId: data.venueId ?? null
      }
    });
    await this.audit.log({
      artistId,
      aggregateType: "Contact",
      aggregateId: row.id,
      action: "contact.created",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: { fullName: row.fullName, contactKind: row.contactKind }
    });
    return row;
  }

  async update(
    artistId: string,
    id: string,
    data: ContactPatchInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    await this.get(artistId, id);
    if (data.venueId != null) {
      await this.assertVenueBelongsToArtist(artistId, data.venueId);
    }
    const patchData: Prisma.ContactUncheckedUpdateInput = {};
    if (data.fullName !== undefined) {
      patchData.fullName = data.fullName;
    }
    if (data.contactKind !== undefined) {
      patchData.contactKind = data.contactKind;
    }
    if (data.role !== undefined) {
      patchData.role = data.role;
    }
    if (data.email !== undefined) {
      patchData.email = data.email;
    }
    if (data.phone !== undefined) {
      patchData.phone = data.phone;
    }
    if (data.notes !== undefined) {
      patchData.notes = data.notes;
    }
    if (data.venueId !== undefined) {
      patchData.venueId = data.venueId;
    }
    const row = await this.prisma.client.contact.update({
      where: { id },
      data: patchData
    });
    await this.audit.log({
      artistId,
      aggregateType: "Contact",
      aggregateId: row.id,
      action: "contact.updated",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: data as Record<string, unknown>
    });
    return row;
  }
}
