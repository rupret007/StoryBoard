/**
 * Connection string for the Prisma CLI (migrate, introspect, studio).
 *
 * The running app keeps using DATABASE_URL, which on Neon is the pooled URL.
 * Set DIRECT_DATABASE_URL to Neon's direct (non-pooled) URL so
 * `prisma migrate deploy` can take the locks a pooler will not hold.
 * When the direct URL is omitted or blank, the CLI uses DATABASE_URL.
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function resolvePrismaDatasourceUrl(env) {
  const direct = typeof env.DIRECT_DATABASE_URL === "string" ? env.DIRECT_DATABASE_URL.trim() : "";
  if (direct) return direct;
  const database = typeof env.DATABASE_URL === "string" ? env.DATABASE_URL.trim() : "";
  if (!database) {
    throw new Error(
      "DATABASE_URL is required for Prisma. Set DIRECT_DATABASE_URL when migrations need a direct connection; otherwise DATABASE_URL is used."
    );
  }
  return database;
}
