const connectionOverrides = [
  "PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE",
  "PGUSER", "PGPASSWORD", "PGPASSFILE", "PGSERVICE", "PGSERVICEFILE",
  "PGOPTIONS", "PGSSLMODE", "PGSSLROOTCERT", "PGSSLCERT", "PGSSLKEY",
  "DOTENV_CONFIG_OVERRIDE"
];

/**
 * Return the explicit test database URL and refuse competing connection settings.
 */
export function requireTestDatabaseUrl(env = process.env) {
  const value = env.STORYBOARD_TEST_DATABASE_URL?.trim();
  if (!value) {
    throw new Error(
      "STORYBOARD_TEST_DATABASE_URL is required; integration tests never fall back to DATABASE_URL."
    );
  }

  const inheritedUrl = env.DATABASE_URL?.trim();
  if (inheritedUrl && inheritedUrl !== value) {
    throw new Error("Unset DATABASE_URL before running database tests. Set STORYBOARD_TEST_DATABASE_URL to a disposable PostgreSQL database.");
  }
  // Prisma migrate prefers DIRECT_DATABASE_URL, which may point at production.
  const direct = env.DIRECT_DATABASE_URL?.trim();
  if (direct && direct !== value) {
    throw new Error("Unset DIRECT_DATABASE_URL before running database tests, or set it to STORYBOARD_TEST_DATABASE_URL.");
  }
  for (const key of connectionOverrides) {
    if (env[key]) {
      throw new Error(`Unset ${key} before running database tests. Put any needed connection settings in STORYBOARD_TEST_DATABASE_URL.`);
    }
  }

  let databaseName;
  try {
    const url = new URL(value);
    if (url.protocol === "postgres:" || url.protocol === "postgresql:") {
      databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
    }
  } catch {
    // Report invalid URL encoding without including the URL or its credentials.
  }
  if (databaseName === undefined) {
    throw new Error("STORYBOARD_TEST_DATABASE_URL must be a valid PostgreSQL URL.");
  }
  if (!/test/i.test(databaseName)) {
    throw new Error(
      "STORYBOARD_TEST_DATABASE_URL must name a dedicated database containing 'test'."
    );
  }
  return value;
}
