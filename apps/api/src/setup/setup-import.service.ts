import { createHash, randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import {
  isSavedSetupShow, pastedVenueKey, sameSetupName, setupShowRecord,
  type SavedSetupShow, type SetupImportCurrent, type SetupImportInput, type SetupImportResult
} from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";

const RECORD = "SetupImport";
const changed = "Your band details changed while you were checking this. Nothing was saved. Check the list again, then save.";

const profileSelect = {
  bookingPitch: true, homeCity: true, homeRegion: true, genres: true, typicalDraw: true, setLengthMinutes: true,
  targetCapacityMin: true, targetCapacityMax: true, pressKitUrl: true, liveVideoUrl: true, updatedAt: true
} as const;
const showSelect = {
  title: true, startsAt: true, locationName: true, productionNotes: true, venue: { select: { name: true, city: true } }
} as const;
type ShowRow = Prisma.BandEventGetPayload<{ select: typeof showSelect }>;

const savedShow = (row: ShowRow): SavedSetupShow => ({
  title: row.title, startsAt: row.startsAt?.toISOString() ?? null, venue: row.venue, place: row.locationName, notes: row.productionNotes
});

/** Saves the facts a person confirmed from their own pasted text. It never receives the text or opens an address in it. */
@Injectable()
export class SetupImportService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async current(artistId: string): Promise<SetupImportCurrent> {
    const db = this.prisma.client;
    const [profile, settings, people, venues, shows] = await Promise.all([
      db.artistBookingProfile.findUnique({ where: { artistId }, select: profileSelect }),
      db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } }),
      db.bandMember.findMany({ where: { artistId }, select: { name: true } }),
      db.venue.findMany({ where: { artistId }, select: { name: true, city: true, region: true } }),
      db.bandEvent.findMany({ where: { artistId, type: "gig", status: { not: "cancelled" } }, select: showSelect })
    ]);
    const { updatedAt, ...fields } = profile ?? { updatedAt: null };
    return {
      profile: profile ? fields as NonNullable<SetupImportCurrent["profile"]> : null,
      profileVersion: updatedAt?.toISOString() ?? null,
      timezone: settings?.timezone ?? null,
      people: people.map((person) => person.name),
      venues,
      shows: shows.map(savedShow)
    };
  }

  async save(artistId: string, input: SetupImportInput, operator: RequestOperator): Promise<SetupImportResult> {
    const { requestKey, ...facts } = input;
    const fingerprint = createHash("sha256").update(JSON.stringify([artistId, facts])).digest("hex");
    const shows = input.shows.map((show) => {
      const record = setupShowRecord(show, input.timezone);
      if (!record.ok) throw new BadRequestException(`${show.title}: ${record.message}`);
      return { ...show, startsAt: record.startsAt, notes: record.notes };
    });

    const run = async (tx: Prisma.TransactionClient): Promise<SetupImportResult> => {
      // Saves for one band wait for each other, so every check below sees the save before it.
      await tx.$queryRaw`SELECT id FROM "Artist" WHERE id = ${artistId} FOR NO KEY UPDATE`;
      // One confirmation is one save. A second tap or a retry gets the first result back.
      const earlier = await tx.auditEvent.findFirst({
        where: { artistId, aggregateType: RECORD, aggregateId: requestKey }, select: { metadata: true }
      });
      if (earlier) {
        const kept = earlier.metadata as { fingerprint?: string; result?: Omit<SetupImportResult, "repeat"> };
        if (kept.fingerprint !== fingerprint || !kept.result) throw new ConflictException("This list was already saved. Paste it again to add more.");
        return { ...kept.result, repeat: true };
      }

      const profileFields = Object.keys(input.profile);
      if (profileFields.length) {
        if (input.expectedProfileVersion) {
          const written = await tx.artistBookingProfile.updateMany({
            where: { artistId, updatedAt: new Date(input.expectedProfileVersion) },
            data: input.profile as Prisma.ArtistBookingProfileUncheckedUpdateManyInput
          });
          if (written.count !== 1) throw new ConflictException(changed);
        } else {
          await tx.artistBookingProfile.create({ data: { ...input.profile, artistId } as Prisma.ArtistBookingProfileUncheckedCreateInput });
        }
      }

      const members = (await tx.bandMember.findMany({ where: { artistId }, select: { name: true } })).map((person) => person.name);
      const people = input.people.filter((person) => {
        if (members.some((name) => sameSetupName(name, person.name))) return false;
        members.push(person.name);
        return true;
      });
      if (people.length) await tx.bandMember.createMany({ data: people.map((person) => ({ ...person, artistId })) });

      const venueIds = new Map((await tx.venue.findMany({
        where: { artistId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true, city: true }
      })).reverse().map((venue) => [pastedVenueKey(venue), venue.id]));
      const venues: Prisma.VenueCreateManyInput[] = [];
      for (const venue of input.venues) {
        const key = pastedVenueKey(venue);
        if (venueIds.has(key)) continue;
        const id = randomUUID();
        venueIds.set(key, id);
        venues.push({ ...venue, id, artistId });
      }
      if (venues.length) await tx.venue.createMany({ data: venues });

      const existing = shows.length ? (await tx.bandEvent.findMany({
        where: { artistId, type: "gig", status: { not: "cancelled" } }, select: showSelect
      })).map(savedShow) : [];
      const fresh = shows.filter((show) => {
        const venue = show.venue === null ? null : input.venues[show.venue]!;
        return !existing.some((saved) => isSavedSetupShow({ title: show.title, startsAt: show.startsAt, venue, place: show.place, notes: show.notes }, saved));
      });
      if (fresh.length) await tx.bandEvent.createMany({
        // Drafts only: nothing here confirms a show, announces it or puts it on a connected calendar.
        data: fresh.map((show) => ({
          artistId, type: "gig" as const, status: "draft" as const, title: show.title, timezone: input.timezone,
          startsAt: show.startsAt ? new Date(show.startsAt) : null,
          venueId: show.venue === null ? null : venueIds.get(pastedVenueKey(input.venues[show.venue]!))!,
          locationName: show.place, productionNotes: show.notes
        }))
      });

      const result = {
        saved: { profile: profileFields.length, people: people.length, venues: venues.length, shows: fresh.length },
        already: { people: input.people.length - people.length, venues: input.venues.length - venues.length, shows: shows.length - fresh.length }
      };
      await this.audit.log({
        artistId, aggregateType: RECORD, aggregateId: requestKey, action: "setup.imported",
        actorLabel: operator.email, actorOperatorId: operator.id,
        // Counts and field names only. The band's words stay in the band's own records.
        metadata: { fingerprint, fields: profileFields, result }
      }, tx);
      return { ...result, repeat: false };
    };

    try {
      return await this.prisma.client.$transaction(run, { timeout: 15_000 });
    } catch (error) {
      // Someone saved a first profile, or removed a venue, between the review and this write.
      if (error && typeof error === "object" && "code" in error && (error.code === "P2002" || error.code === "P2003")) throw new ConflictException(changed);
      throw error;
    }
  }
}
