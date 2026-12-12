import { BadRequestException } from "@nestjs/common";
import { dealDay, knownIanaTimeZone, showDateTiming } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { BookingStage } from "../generated/prisma/enums";

function venueHoldForDate(evidence: unknown, date: string) {
  if (!Array.isArray(evidence)) return null;
  if (evidence.some((fact) => Array.isArray(fact?.unavailableVenueDates) && fact.unavailableVenueDates.includes(date))) {
    return { unavailable: true } as const;
  }
  for (const fact of evidence) {
    if (!fact || typeof fact !== "object") continue;
    if (Array.isArray(fact.confirmedVenueDates) && fact.confirmedVenueDates.includes(date)) {
      return { confirmed: true, position: null, challenged: false };
    }
    if (!Array.isArray(fact.venueHolds)) continue;
    const hold = fact.venueHolds.find((item: unknown) => item && typeof item === "object" && "date" in item && item.date === date);
    if (hold) {
      const position = hold.position === 1 || hold.position === 2 ? hold.position : null;
      return { confirmed: false, position, challenged: hold.challenged === true };
    }
  }
  return null;
}

/** All booking confirmation paths respect the latest venue evidence for the chosen date. */
export async function assertVenueHoldCanConfirm(
  tx: Pick<Prisma.TransactionClient, "bookingReply" | "managerSettings">,
  artistId: string, opportunity: { id: string; stage: BookingStage; targetDate: Date | null; holdExpiresOn: Date | null },
  date: string, now = new Date()
) {
  const replies = await tx.bookingReply.findMany({
    where: { artistId, opportunityId: opportunity.id },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    select: { evidence: true }
  });
  for (const reply of replies) {
    const hold = venueHoldForDate(reply.evidence, date);
    if (!hold) continue;
    if ("unavailable" in hold) {
      throw new BadRequestException("The venue says this date is unavailable. Ask them to confirm before booking.");
    }
    if (hold.confirmed) return;
    if (hold.position === null && !hold.challenged) continue;
    if (hold.position === 2) {
      throw new BadRequestException("The venue gave you second hold. Wait for the first hold to clear or ask the venue to confirm.");
    }
    if (hold.challenged) {
      if (hold.position !== 1) throw new BadRequestException("Ask the venue who has first hold before booking.");
      const settings = await tx.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
      const expiresOn = dealDay(opportunity.holdExpiresOn);
      const timing = expiresOn ? showDateTiming(expiresOn, now, knownIanaTimeZone(settings?.timezone)) : null;
      const recorded = opportunity.stage === BookingStage.hold && dealDay(opportunity.targetDate) === date && expiresOn;
      if (!recorded || timing !== "current") {
        throw new BadRequestException(recorded && timing === "uncertain"
          ? "Set the band timezone before booking this challenged hold. The deadline can't be checked without it."
          : "Confirm the challenge deadline with the venue and record an active hold before booking.");
      }
    }
    return;
  }
}
