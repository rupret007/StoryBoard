import { Prisma } from "../generated/prisma/client";
import { BadRequestException, Injectable } from "@nestjs/common";
import type { ArtistBookingProfileInput } from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";
import { profileOpenDates } from "./open-dates";

export type BookingProfileReadiness = {
  ready: boolean;
  missing: string[];
};

export function bookingProfileReadiness(profile: {
  homeCity: string | null;
  genres: string[];
  targetCapacityMin: number | null;
  targetCapacityMax: number | null;
  bookingPitch: string | null;
} | null): BookingProfileReadiness {
  const missing: string[] = [];
  if (!profile?.homeCity?.trim()) missing.push("home market");
  if (!profile?.genres?.length) missing.push("at least one genre");
  if (profile?.targetCapacityMin == null || profile.targetCapacityMax == null) {
    missing.push("target capacity range");
  }
  if (!profile?.bookingPitch?.trim()) missing.push("booking pitch");
  return { ready: missing.length === 0, missing };
}

@Injectable()
export class BookingProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  async get(artistId: string) {
    const profile = await this.prisma.client.artistBookingProfile.findUnique({
      where: { artistId }
    });
    return { profile, ...bookingProfileReadiness(profile) };
  }

  async assertReady(artistId: string) {
    const profile = await this.prisma.client.artistBookingProfile.findUnique({
      where: { artistId }
    });
    const readiness = bookingProfileReadiness(profile);
    if (!profile || !readiness.ready) {
      throw new BadRequestException(
        `Complete the booking profile before continuing: ${readiness.missing.join(", ") || "booking profile"}.`
      );
    }
    return profile;
  }

  async openDates(artistId: string) {
    const profile = await this.prisma.client.artistBookingProfile.findUnique({
      where: { artistId }, select: { preferredShowDays: true }
    });
    return profileOpenDates(this.prisma.client, artistId, profile?.preferredShowDays, new Date());
  }

  async put(
    artistId: string,
    data: ArtistBookingProfileInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    const genres = data.genres
      ? [...new Set(data.genres.map((genre) => genre.trim()))]
      : undefined;
    const promo = {
      ...(data.activePromoTitle !== undefined ? { activePromoTitle: data.activePromoTitle } : {}),
      ...(data.activePromoUrl !== undefined ? { activePromoUrl: data.activePromoUrl } : {}),
      ...(data.showSwapMarket !== undefined ? { showSwapMarket: data.showSwapMarket } : {}),
      ...(data.setLengthMinutes !== undefined ? { setLengthMinutes: data.setLengthMinutes } : {}),
      ...(data.changeoverMinutes !== undefined ? { changeoverMinutes: data.changeoverMinutes } : {}),
      ...(data.outreachWritingRules !== undefined
        ? { outreachWritingRules: data.outreachWritingRules === null ? Prisma.DbNull : data.outreachWritingRules }
        : {})
    };
    const create = {
      ...promo,
      artistId,
      homeCity: data.homeCity ?? null,
      homeRegion: data.homeRegion ?? null,
      homeCountry: data.homeCountry ?? null,
      genres: genres ?? [],
      targetCapacityMin: data.targetCapacityMin ?? null,
      targetCapacityMax: data.targetCapacityMax ?? null,
      bookingPitch: data.bookingPitch ?? null,
      pressKitUrl: data.pressKitUrl ?? null,
      liveVideoUrl: data.liveVideoUrl ?? null,
      ...(data.preferredShowDays !== undefined ? { preferredShowDays: data.preferredShowDays } : {}),
      typicalDraw: data.typicalDraw ?? null
    };
    const update = {
      ...promo,
      ...(data.homeCity !== undefined ? { homeCity: data.homeCity } : {}),
      ...(data.homeRegion !== undefined ? { homeRegion: data.homeRegion } : {}),
      ...(data.homeCountry !== undefined
        ? { homeCountry: data.homeCountry }
        : {}),
      ...(genres !== undefined ? { genres } : {}),
      ...(data.targetCapacityMin !== undefined
        ? { targetCapacityMin: data.targetCapacityMin }
        : {}),
      ...(data.targetCapacityMax !== undefined
        ? { targetCapacityMax: data.targetCapacityMax }
        : {}),
      ...(data.bookingPitch !== undefined ? { bookingPitch: data.bookingPitch } : {}),
      ...(data.pressKitUrl !== undefined ? { pressKitUrl: data.pressKitUrl } : {}),
      ...(data.liveVideoUrl !== undefined ? { liveVideoUrl: data.liveVideoUrl } : {}),
      ...(data.preferredShowDays !== undefined ? { preferredShowDays: data.preferredShowDays } : {}),
      ...(data.typicalDraw !== undefined ? { typicalDraw: data.typicalDraw } : {})
    };
    const profile = await this.prisma.client.artistBookingProfile.upsert({
      where: { artistId },
      create,
      update
    });
    const readiness = bookingProfileReadiness(profile);
    await this.audit.log({
      artistId,
      aggregateType: "ArtistBookingProfile",
      aggregateId: profile.id,
      action: "booking_profile.saved",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: { ready: readiness.ready, updatedFields: Object.keys(data) }
    });
    return { profile, ...readiness };
  }
}
