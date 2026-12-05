import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  bookingOrganizationSummary,
  type BookingOrganizationCreateInput,
  type BookingOrganizationPatchInput,
  type BookingOrganizationVenuesInput
} from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";

type Actor = { actorLabel: string; actorOperatorId: string };

const duplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/**
 * Promoters, venue groups, festivals and agencies, per band. Viewers read;
 * members create, rename and link this band's venues. Nothing is contacted.
 */
@Injectable()
export class BookingOrganizationsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(artistId: string, now = new Date()) {
    const rows = await this.prisma.client.bookingOrganization.findMany({
      where: { artistId },
      select: {
        id: true, name: true, kind: true, notes: true, updatedAt: true,
        venues: {
          where: { artistId },
          select: {
            id: true, name: true, city: true, doNotContact: true, relationshipTier: true,
            events: { where: { artistId, type: "gig" }, select: { startsAt: true, status: true } },
            opportunities: { where: { artistId }, select: { stage: true } }
          },
          orderBy: [{ name: "asc" }, { id: "asc" }]
        }
      },
      orderBy: [{ name: "asc" }, { id: "asc" }]
    });
    return rows.map((row) => ({
      id: row.id, name: row.name, kind: row.kind, notes: row.notes, updatedAt: row.updatedAt.toISOString(),
      venues: row.venues.map((venue) => ({ id: venue.id, name: venue.name, city: venue.city, doNotContact: venue.doNotContact, tier: venue.relationshipTier })),
      summary: bookingOrganizationSummary(row.venues.map((venue) => ({ doNotContact: venue.doNotContact, gigs: venue.events, bookings: venue.opportunities })), now)
    }));
  }

  private async owned(artistId: string, id: string) {
    const row = await this.prisma.client.bookingOrganization.findFirst({ where: { id, artistId }, select: { id: true } });
    if (!row) throw new NotFoundException("Organization not found");
    return row;
  }

  async create(artistId: string, input: BookingOrganizationCreateInput, actor: Actor) {
    try {
      const row = await this.prisma.client.bookingOrganization.create({
        data: { artistId, name: input.name, kind: input.kind, notes: input.notes ?? null },
        select: { id: true }
      });
      await this.audit.log({ artistId, aggregateType: "BookingOrganization", aggregateId: row.id, action: "booking_organization.created", ...actor, metadata: { kind: input.kind } });
      return { id: row.id };
    } catch (error) {
      if (duplicate(error)) throw new ConflictException("This band already has an organization with that name.");
      throw error;
    }
  }

  async update(artistId: string, id: string, input: BookingOrganizationPatchInput, actor: Actor) {
    await this.owned(artistId, id);
    try {
      await this.prisma.client.bookingOrganization.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {})
        }
      });
    } catch (error) {
      if (duplicate(error)) throw new ConflictException("This band already has an organization with that name.");
      throw error;
    }
    await this.audit.log({ artistId, aggregateType: "BookingOrganization", aggregateId: id, action: "booking_organization.updated", ...actor, metadata: { fields: Object.keys(input).sort() } });
    return { id };
  }

  /** Replace which of this band's venues the organization books. Another band's venue is refused. */
  async setVenues(artistId: string, id: string, input: BookingOrganizationVenuesInput, actor: Actor) {
    const result = await this.prisma.client.$transaction(async (tx) => {
      const org = await tx.bookingOrganization.findFirst({ where: { id, artistId }, select: { id: true } });
      if (!org) throw new NotFoundException("Organization not found");
      const venues = await tx.venue.findMany({ where: { artistId, id: { in: input.venueIds } }, select: { id: true, organizationId: true } });
      if (venues.length !== input.venueIds.length) throw new BadRequestException("Pick venues from this band's list.");
      const removed = await tx.venue.updateMany({ where: { artistId, organizationId: id, id: { notIn: input.venueIds } }, data: { organizationId: null } });
      const moved = venues.filter((venue) => venue.organizationId && venue.organizationId !== id).length;
      const added = venues.filter((venue) => venue.organizationId !== id).length;
      if (input.venueIds.length) await tx.venue.updateMany({ where: { artistId, id: { in: input.venueIds } }, data: { organizationId: id } });
      return { added, removed: removed.count, moved };
    });
    await this.audit.log({ artistId, aggregateType: "BookingOrganization", aggregateId: id, action: "booking_organization.venues_set", ...actor, metadata: { ...result, total: input.venueIds.length } });
    return { id, ...result };
  }
}
