import { Injectable, NotFoundException } from "@nestjs/common";
import { buildEpk, type Epk } from "@storyboard/shared";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class EpkService {
  constructor(private readonly prisma: PrismaService) {}

  async get(artistId: string): Promise<Epk> {
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: {
        name: true,
        bookingProfile: {
          select: {
            homeCity: true,
            homeRegion: true,
            homeCountry: true,
            genres: true,
            targetCapacityMin: true,
            targetCapacityMax: true,
            bookingPitch: true,
            pressKitUrl: true,
            liveVideoUrl: true
          }
        },
        bandMembers: {
          where: { active: true },
          orderBy: [{ name: "asc" }, { id: "asc" }],
          select: { name: true, roles: true, active: true }
        }
      }
    });
    if (!artist) throw new NotFoundException("Band not found");
    return buildEpk(artist);
  }
}
