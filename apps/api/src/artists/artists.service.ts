import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class ArtistsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Read-only lookup. Reading must never create a band: only seeding and onboarding do. */
  findDefaultArtist() {
    return this.prisma.client.artist.findUnique({ where: { slug: "default" } });
  }
}
