import { ConflictException } from "@nestjs/common";
import { BOOKING_STAGE_STALE_MESSAGE } from "@storyboard/shared";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import {
  isAbortedSerialization, isUniqueConstraintViolation, pauseBeforeReplay, SHOW_SAVE_ATTEMPTS
} from "../lib/aborted-serialization";

export async function saveBookingConfirmation<T>(
  client: Pick<PrismaClient, "$transaction">,
  source: "stage" | "deal",
  confirm: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await client.$transaction(async (tx) => {
        // A manual show save can already hold the band lock. After an abort,
        // queue behind show writers before any read fixes the new snapshot.
        if (attempt > 1) await tx.$executeRaw`LOCK TABLE "BandEvent" IN SHARE ROW EXCLUSIVE MODE`;
        return confirm(tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (!isAbortedSerialization(error)) {
        if (!isUniqueConstraintViolation(error)) throw error;
        // Acceptance can reuse a concurrently created show. A stage change
        // requires a fresh review before promoting a newly linked gig.
        if (source === "stage") throw new ConflictException(BOOKING_STAGE_STALE_MESSAGE);
      }
      if (attempt >= SHOW_SAVE_ATTEMPTS) throw new ConflictException("Could not save the show. Try again.");
      await pauseBeforeReplay(attempt);
    }
  }
}
