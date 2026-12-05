import { Injectable } from "@nestjs/common";
import type { PrismaClient } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { venueTimeZone } from "../venues/venue-contact-history";
import { loadOutcomeLearning } from "./outcome-learning";

/** Reply and booking rates for this band's past pitches. Read-only; counts and labels only. */
@Injectable()
export class OutcomeLearningService {
  constructor(private readonly prisma: PrismaService) {}

  async get(artistId: string, now = new Date()) {
    const db = this.prisma.client as unknown as PrismaClient;
    const zone = await venueTimeZone(db, artistId);
    return { ...(await loadOutcomeLearning(db, artistId, zone)), timezone: zone, generatedAt: now.toISOString() };
  }
}
