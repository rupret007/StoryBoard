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
