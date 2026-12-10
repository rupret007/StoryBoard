import { Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { buildMusicEvent, buildMusicGroup, enrichMusicEvent, formatJsonLd, type MusicEventDetails } from "@storyboard/shared";
import { PrismaService } from "../prisma/prisma.service";

const bandSelect = { name: true, bookingProfile: { select: { genres: true } } } as const;

@Injectable()
export class SeoExportService {
  constructor(private readonly prisma: PrismaService) {}

  async group(artistId: string) {
    const band = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: bandSelect
    });
    if (!band) throw new NotFoundException("Band not found");
    return this.render(() => buildMusicGroup({ name: band.name, genres: band.bookingProfile?.genres ?? [] }));
  }

  async event(artistId: string, id: string, details: MusicEventDetails = {}) {
    const event = await this.prisma.client.bandEvent.findFirst({
      where: { id, artistId, type: "gig", status: { in: ["confirmed", "completed", "cancelled"] } },
      select: {
        title: true, type: true, status: true, startsAt: true, endsAt: true, timezone: true,
        locationName: true, address: true,
        venue: { where: { artistId }, select: { name: true, addressLine: true, city: true, region: true, country: true } },
        artist: { select: bandSelect }
      }
    });
    if (!event) throw new NotFoundException("Show not found");
    return this.render(() => enrichMusicEvent(buildMusicEvent(event, {
      name: event.artist.name,
      genres: event.artist.bookingProfile?.genres ?? []
    }), details));
  }

  private render(build: () => Parameters<typeof formatJsonLd>[0]) {
    try {
      return formatJsonLd(build());
    } catch (error) {
      if (error instanceof Error) throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }
}
