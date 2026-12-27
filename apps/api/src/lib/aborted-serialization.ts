export function isAbortedSerialization(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "P2034") return true;
  // Prisma's pg adapter can expose a COMMIT serialization failure directly,
  // without a Prisma error code. SQLSTATE 40001 guarantees this transaction
  // aborted; unknown COMMIT/connection failures must never be replayed.
  if (!("name" in error) || error.name !== "DriverAdapterError" || !("cause" in error)) return false;
  const cause = error.cause;
  return Boolean(cause && typeof cause === "object" &&
    "originalCode" in cause && cause.originalCode === "40001" &&
    "kind" in cause && cause.kind === "TransactionWriteConflict");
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
