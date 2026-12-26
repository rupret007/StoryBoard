import { Injectable } from "@nestjs/common";
import { buildFirstRunChecklist, type SetupStatus } from "@storyboard/shared";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class SetupService {
  constructor(private readonly prisma: PrismaService) {}

  async get(artistId: string, now = new Date()): Promise<SetupStatus> {
    const artist = await this.prisma.client.artist.findUniqueOrThrow({
      where: { id: artistId },
      select: {
        name: true,
        bookingProfile: {
          select: {
            homeCity: true, homeRegion: true, genres: true,
            targetCapacityMin: true, targetCapacityMax: true, bookingPitch: true
          }
        },
        bookingAgentSettings: { select: { minFeeMinor: true, blackoutDates: true } },
        venues: { take: 1, select: { id: true } },
        bookingProspects: { take: 1, select: { id: true } },
        documentTemplates: { where: { kind: "pitch_first" }, take: 1, select: { id: true } },
        bookingCampaigns: { where: { deliveryMode: "draft_only" }, take: 1, select: { id: true } },
        // A past show can't be promoted, even if nobody marked it finished. A day's grace keeps tonight's show in.
        events: {
          where: {
            type: "gig", status: { in: ["draft", "hold", "confirmed"] },
            OR: [{ startsAt: null }, { startsAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) } }]
          },
          take: 1, select: { id: true }
        },
        _count: { select: { events: { where: { type: "gig" } } } },
        socialPosts: { take: 1, select: { id: true } }
      }
    });

    return buildFirstRunChecklist({
      artistId,
      bandName: artist.name,
      bookingProfile: artist.bookingProfile,
      bookingPreferences: artist.bookingAgentSettings,
      hasVenueOrLead: Boolean(artist.venues.length || artist.bookingProspects.length),
      hasPitchTemplate: Boolean(artist.documentTemplates.length),
      hasDraftCampaign: Boolean(artist.bookingCampaigns.length),
      hasShow: artist._count.events > 0,
      hasShowAhead: Boolean(artist.events.length),
      hasPost: Boolean(artist.socialPosts.length)
    });
  }
}
