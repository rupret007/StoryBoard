import "dotenv/config";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildDemoWorkspace, DEMO_ARTIST_SLUG } from "./demo-data.mjs";

const demoIdPrefix = `${DEMO_ARTIST_SLUG}-`;
class DemoCommandError extends Error {}

// Table and column names come from this script and the built-in fixture only.
async function insert(client, table, row) {
  const columns = Object.keys(row).map((key) => `"${key}"`).join(", ");
  const params = Object.keys(row).map((_, index) => `$${index + 1}`).join(", ");
  const values = Object.values(row).map((value) => value instanceof Date ? value.toISOString() : value);
  await client.query(`INSERT INTO "${table}" (${columns}) VALUES (${params})`, values);
}

async function seed(client, artistId, operatorId, now) {
  const demo = buildDemoWorkspace(now);
  const timestamps = { createdAt: now, updatedAt: now };
  await insert(client, "Artist", { id: artistId, ...demo.artist, ...timestamps });

  const insertForArtist = async (table, data) => {
    const id = randomUUID();
    await insert(client, table, { ...data, id, artistId, ...timestamps });
    return id;
  };

  await insert(client, "ArtistMembership", {
    id: randomUUID(), artistId, operatorId, role: "viewer", createdAt: now
  });
  await insertForArtist("ArtistBookingProfile", demo.bookingProfile);
  await insertForArtist("BookingAgentSettings", {
    ...demo.bookingAgentSettings,
    blackoutDates: JSON.stringify(demo.bookingAgentSettings.blackoutDates)
  });

  for (const member of demo.lineup) await insertForArtist("BandMember", member);
  for (const template of demo.templates) await insertForArtist("DocumentTemplate", template);

  const opportunityByVenue = new Map(demo.opportunities.map((row) => [row.venueRef, row]));
  for (const { ref, venue, contact, prospect } of demo.venues) {
    const venueId = await insertForArtist("Venue", venue);
    const contactId = await insertForArtist("Contact", { ...contact, venueId });
    const opportunity = opportunityByVenue.get(ref);
    let opportunityId = null;
    if (opportunity) {
      const { venueRef, task, ...details } = opportunity;
      opportunityId = await insertForArtist("BookingOpportunity", {
        ...details, venueId, marketNotes: "Fictional demo opportunity.", sourceSystem: "demo", sourceRef: venueRef
      });
      await insertForArtist("Task", { ...task, opportunityId });
    }
    await insertForArtist("BookingProspect", {
      ...venue, ...prospect, venueId, contactId, opportunityId, convertedAt: opportunityId ? now : null
    });
  }

  await insert(client, "AuditEvent", {
    id: randomUUID(), artistId, aggregateType: "artist", aggregateId: artistId,
    action: "demo.seeded", actorLabel: "demo:seed", metadata: { fictional: true }, createdAt: now
  });
}

async function main() {
  const args = process.argv.slice(2);
  const reset = args.length === 1 && args[0] === "--reset";
  if (args.length && !reset) throw new DemoCommandError("Use pnpm demo:seed or pnpm demo:reset without arguments.");
  if (process.env.NODE_ENV === "production" && process.env.DEMO_SEED_FORCE !== "true") {
    throw new DemoCommandError("Demo commands require DEMO_SEED_FORCE=true in production.");
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new DemoCommandError("DATABASE_URL is required for the demo workspace.");

  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    // Keep simultaneous seed and reset commands from racing for the same slug.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [DEMO_ARTIST_SLUG]);
    const { rows: [artist] } = await client.query(
      `SELECT id FROM "Artist" WHERE slug = $1 FOR UPDATE`, [DEMO_ARTIST_SLUG]
    );
    if (artist && !artist.id.startsWith(demoIdPrefix)) {
      throw new DemoCommandError("The demo-band slug is in use by a workspace this seed did not create.");
    }

    let message;
    if (reset) {
      if (artist) {
        await client.query(`DELETE FROM "AuditEvent" WHERE "artistId" = $1`, [artist.id]);
        await client.query(`DELETE FROM "Artist" WHERE id = $1 AND slug = $2`, [artist.id, DEMO_ARTIST_SLUG]);
      }
      message = artist ? "Removed Demo Band and its sample data." : "Demo Band is already absent.";
    } else if (artist) {
      message = "Demo Band already exists. To refresh its sample dates, reset and seed it again.";
    } else {
      const email = process.env.SEED_OPERATOR_EMAIL?.trim() || "dev@localhost";
      const { rows: [operator] } = await client.query(`SELECT id FROM "Operator" WHERE email = $1`, [email]);
      if (!operator) throw new DemoCommandError("Sign in first or run pnpm db:seed to set up the configured local operator.");
      await seed(client, `${demoIdPrefix}${randomUUID()}`, operator.id, new Date());
      message = "Created Demo Band. Select it in the band switcher to explore as a viewer.";
    }

    await client.query("COMMIT");
    console.log(message);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  // PostgreSQL errors can include connection or row details. Avoid logging them.
  console.error(error instanceof DemoCommandError
    ? error.message
    : "Demo command failed. Verify the database is reachable and all StoryBoard migrations are applied.");
  process.exitCode = 1;
});
