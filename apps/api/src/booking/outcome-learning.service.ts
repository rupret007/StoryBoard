import { Injectable } from "@nestjs/common";
import type { PrismaClient } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { venueTimeZone } from "../venues/venue-contact-history";
import { loadOutcomeLearning, loadWhatsWorking } from "./outcome-learning";

/** Reply and booking rates for this band's past pitches. Read-only; counts and labels only. */
@Injectable()
export class OutcomeLearningService {
  constructor(private readonly prisma: PrismaService) {}

  async get(artistId: string, now = new Date()) {
    const db = this.prisma.client as unknown as PrismaClient;
    const zone = await venueTimeZone(db, artistId);
    return { ...(await loadOutcomeLearning(db, artistId, zone)), timezone: zone, generatedAt: now.toISOString() };
  }

  /**
   * How far this band's pitches got, step by step, for the Today card. Counts,
   * 95% ranges and plain labels only; no names, fees or contacts. Read-only.
   * The band id is echoed so a caller can check the answer is for the band it asked about.
   */
  async whatsWorking(artistId: string, now = new Date()) {
    const db = this.prisma.client as unknown as PrismaClient;
    const zone = await venueTimeZone(db, artistId);
    return { ...(await loadWhatsWorking(db, artistId, zone)), artistId, timezone: zone, generatedAt: now.toISOString() };
  }
}
