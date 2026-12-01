import { Injectable } from "@nestjs/common";
import type { SetupStatus } from "@storyboard/shared";
import { bookingProfileReadiness } from "../booking/booking-profiles.service";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class SetupService {
  constructor(private readonly prisma: PrismaService) {}

  async get(artistId: string): Promise<SetupStatus> {
    const db = this.prisma.client;
    const [profile, member, venueCount, template, campaign, membershipCount, invite] =
      await Promise.all([
        db.artistBookingProfile.findUnique({
          where: { artistId },
          select: {
            homeCity: true,
            genres: true,
            targetCapacityMin: true,
            targetCapacityMax: true,
            bookingPitch: true,
            pressKitUrl: true,
            liveVideoUrl: true
          }
        }),
        db.bandMember.findFirst({ where: { artistId, active: true }, select: { id: true } }),
        db.venue.count({ where: { artistId }, take: 3 }),
        db.documentTemplate.findFirst({ where: { artistId, kind: "pitch_first" }, select: { id: true } }),
        db.bookingCampaign.findFirst({ where: { artistId }, select: { id: true } }),
        db.artistMembership.count({ where: { artistId }, take: 2 }),
        db.artistMembershipInvite.findFirst({
          where: { artistId, status: "pending" },
          select: { id: true }
        })
      ]);

    const { ready, missing } = bookingProfileReadiness(profile);
    const hasPressMaterials = Boolean(profile?.pressKitUrl?.trim() || profile?.liveVideoUrl?.trim());
    const steps: SetupStatus["steps"] = [
      {
        id: "profile",
        title: "Booking profile",
        done: ready,
        detail: ready ? "Your booking profile is ready." : `Add ${missing.join(", ")} in Find shows, then save your profile.`,
        href: "/prospects#booking-profile"
      },
      {
        id: "members",
        title: "Active band member",
        done: Boolean(member),
        detail: member
          ? "Your lineup has an active member."
          : "Add a name in Manager’s guided setup and submit it. After guided setup, use Edit context → Working lineup.",
        href: "/manager#band-context"
      },
      {
        id: "press_kit",
        title: "Press kit or live video",
        done: hasPressMaterials,
        detail: hasPressMaterials
          ? "Your booking profile includes a press kit or live video link."
          : "Save a press kit URL or live video URL in your booking profile.",
        href: "/prospects#booking-profile"
      },
      {
        id: "venues",
        title: "Three venues",
        done: venueCount >= 3,
        detail: `${venueCount} of 3 venues added.${venueCount < 3 ? " Use Add venue to save rooms you want to play." : ""}`,
        href: "/venues#add-venue"
      },
      {
        id: "templates",
        title: "First-pitch template",
        done: Boolean(template),
        detail: template
          ? "Your first-pitch template is available for draft campaigns."
          : "Save a reusable email body in the First-pitch template section of Pitch campaigns.",
        href: "/booking-campaigns#first-pitch-template"
      },
      {
        id: "first_campaign",
        title: "First pitch campaign",
        done: Boolean(campaign),
        detail: campaign
          ? "You have a pitch campaign to work from."
          : "Name your draft, load your saved first-pitch template, and choose Create campaign.",
        href: "/booking-campaigns#new-campaign"
      },
      {
        id: "team",
        title: "Teammate invite",
        done: membershipCount > 1 || Boolean(invite),
        detail: membershipCount > 1 || invite
          ? "Your workspace has a teammate or a pending invite."
          : "Use Team to invite someone to share booking work.",
        href: "/team"
      }
    ];
    const requiredSteps = steps.filter((step) => step.id !== "team");
    return {
      artistId,
      completed: requiredSteps.filter((step) => step.done).length,
      total: requiredSteps.length,
      nextStepId: requiredSteps.find((step) => !step.done)?.id ?? null,
      steps
    };
  }
}
