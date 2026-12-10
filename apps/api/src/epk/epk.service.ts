import { Injectable, NotFoundException } from "@nestjs/common";
import { buildEpk, type Epk } from "@storyboard/shared";
import type { PrismaClient } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";

export async function readEpk(db: Pick<PrismaClient, "artist">, artistId: string): Promise<Epk> {
  const artist = await db.artist.findUnique({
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

@Injectable()
export class EpkService {
  constructor(private readonly prisma: PrismaService) {}

  get(artistId: string): Promise<Epk> {
    return readEpk(this.prisma.client, artistId);
  }
}
