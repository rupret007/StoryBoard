import { ConflictException } from "@nestjs/common";
import type { Prisma, PrismaClient } from "../generated/prisma/client";

function adapterCause(adapter: unknown) {
  if (!adapter || typeof adapter !== "object" || !("cause" in adapter)) return;
  const cause = adapter.cause;
  if (cause && typeof cause === "object" && "originalCode" in cause) return cause;
}

export function isAbortedSerialization(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "P2034") return true;
  // $executeRaw wraps a deadlock at LOCK TABLE in Prisma's generic raw query error.
  if ("code" in error && error.code === "P2010") {
    const meta = "meta" in error ? error.meta : null;
    if (!meta || typeof meta !== "object" || !("driverAdapterError" in meta)) return false;
    return adapterCause(meta.driverAdapterError)?.originalCode === "40P01";
  }
  // Prisma's pg adapter can expose a COMMIT serialization failure directly,
  // without a Prisma error code. SQLSTATE 40001 guarantees this transaction
  // aborted; unknown COMMIT/connection failures must never be replayed.
  if (!("name" in error) || error.name !== "DriverAdapterError") return false;
  const cause = adapterCause(error);
  if (!cause) return false;
  // 40P01: PostgreSQL ended a deadlock by rolling this transaction back. The adapter does not map it.
  return cause.originalCode === "40P01" ||
    (cause.originalCode === "40001" && "kind" in cause && cause.kind === "TransactionWriteConflict");
}

/** A show save runs at most this many times, counting the first attempt. */
export const SHOW_SAVE_ATTEMPTS = 3;

/**
 * Milliseconds to wait before replaying a show save after attempt `attempt` aborted.
 * A replay that starts at once can meet the other save again; the pause grows and is
 * uneven so the two saves stop colliding and the later one reads the earlier commit.
 */
export function replayPauseMs(attempt: number): number {
  return 20 * attempt + Math.floor(Math.random() * 30);
}

export function pauseBeforeReplay(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, replayPauseMs(attempt)));
}

/**
 * Waits for every open show write and holds back new ones until this transaction ends. Readers
 * stay free. It must be the first statement: any SELECT, even for an advisory lock, fixes the
 * snapshot before the wait, and the queue is then useless.
 */
export async function queueBehindShowWriters(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`LOCK TABLE "BandEvent" IN SHARE ROW EXCLUSIVE MODE`;
}

/**
 * Runs one show write, from Shows or from Booking. PostgreSQL can abort it because an unrelated
 * band saved at the same moment. An abort leaves nothing behind, so the whole write, with its
 * date review, runs again on a fresh snapshot.
 *
 * Stage changes and deal acceptance can run while a manual save holds the band's lock.
 * They pass null to skip that lock. Other callers start under their own band's lock.
 * Predicate locks can span unrelated shows, so later attempts queue behind all show writers
 * before the first read: Shows on its last attempt, Booking from its second.
 */
export async function saveShowOnce<T>(
  client: Pick<PrismaClient, "$transaction">, bandLockId: string | null,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  { canReplay = isAbortedSerialization, queueFrom = SHOW_SAVE_ATTEMPTS }: {
    canReplay?: (error: unknown) => boolean; queueFrom?: number;
  } = {}
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await client.$transaction(async (tx) => {
        if (attempt >= queueFrom) await queueBehindShowWriters(tx);
        else if (bandLockId !== null) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${bandLockId}))`;
        return write(tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (!canReplay(error)) throw error;
      if (attempt >= SHOW_SAVE_ATTEMPTS) throw new ConflictException("Could not save the show. Try again.");
      await pauseBeforeReplay(attempt);
    }
  }
}

/**
 * Runs the promotion step that follows a committed show save. It has its own transaction. If it
 * keeps aborting, the show is still saved and the member can use Promote this show.
 */
export async function replayAfterShowSave(step: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await step();
    } catch (error) {
      if (!isAbortedSerialization(error)) throw error;
      if (attempt >= SHOW_SAVE_ATTEMPTS) return;
      await pauseBeforeReplay(attempt);
    }
  }
}

/**
 * Prisma P2002 / Postgres 23505: another transaction inserted the same unique
 * row first. The whole transaction rolled back, so replaying it reads the row
 * the other writer committed and takes the update path instead of the insert.
 */
export function isUniqueConstraintViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "P2002") return true;
  if (!("name" in error) || error.name !== "DriverAdapterError" || !("cause" in error)) return false;
  const cause = error.cause;
  return Boolean(cause && typeof cause === "object" &&
    "originalCode" in cause && cause.originalCode === "23505" &&
    "kind" in cause && cause.kind === "UniqueConstraintViolation");
}
