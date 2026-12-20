#!/usr/bin/env node
import "dotenv/config";
import pg from "pg";

const SKIP_TABLES = new Set([
  "_prisma_migrations",
  "waitlist_signups",
  "StripeWebhookEvent",
  "PersonalGoogleConnection"
]);

export function quoteIdent(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error("Unsafe SQL identifier");
  return `"${name}"`;
}

export function parseBandDrillArgs(argv) {
  const options = { artistId: null, dryRun: true, restore: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--artist-id") {
      options.artistId = argv[++i];
    } else if (arg === "--dry-run") {
      options.dryRun = true;
      options.restore = false;
    } else if (arg === "--restore") {
      options.restore = true;
      options.dryRun = false;
    } else {
      throw new Error("Invalid option. Use --artist-id, --dry-run, or --restore.");
    }
  }
  if (!options.artistId || !/^[A-Za-z0-9_-]+$/.test(options.artistId)) {
    throw new Error("--artist-id is required.");
  }
  return options;
}

function rowKey(table, row, primaryKey) {
  return `${table}:${primaryKey.map((column) => String(row[column])).join("\u0000")}`;
}

function cloneRow(row) {
  return JSON.parse(JSON.stringify(row));
}

export function extractBand(catalog, artistId) {
  const extracted = {};
  const seen = new Set();
  const tables = Object.keys(catalog.tables).filter((name) => !SKIP_TABLES.has(name));

  const take = (table, row) => {
    const pk = catalog.tables[table].primaryKey;
    const key = rowKey(table, row, pk);
    if (seen.has(key)) return false;
    seen.add(key);
    extracted[table] ??= [];
    extracted[table].push(cloneRow(row));
    return true;
  };

  const artistTable = catalog.tables.Artist;
  if (!artistTable) throw new Error("Artist table is required");
  for (const row of artistTable.rows) {
    if (row.id === artistId) take("Artist", row);
  }
  if (!extracted.Artist?.length) throw new Error("Band was not found");

  for (const table of tables) {
    const meta = catalog.tables[table];
    if (!meta.columns.includes("artistId")) continue;
    for (const row of meta.rows) {
      if (row.artistId === artistId) take(table, row);
    }
  }

  let grew = true;
  while (grew) {
    grew = false;
    for (const table of tables) {
      const meta = catalog.tables[table];
      for (const row of meta.rows) {
        const pk = meta.primaryKey;
        if (seen.has(rowKey(table, row, pk))) continue;
        if (meta.columns.includes("artistId") && row.artistId !== artistId) continue;
        const belongs = meta.foreignKeys.some((fk) => {
          if (fk.referencedTable === "Operator" || SKIP_TABLES.has(fk.referencedTable)) return false;
          const parentRows = extracted[fk.referencedTable] ?? [];
          return parentRows.some((parent) =>
            fk.columns.every((column, index) => parent[fk.referencedColumns[index]] === row[column])
          );
        });
        if (belongs) grew = take(table, row) || grew;
      }
    }
    const operators = catalog.tables.Operator;
    if (operators) {
      const referenced = new Set();
      for (const [table, rows] of Object.entries(extracted)) {
        for (const fk of catalog.tables[table].foreignKeys) {
          if (fk.referencedTable !== "Operator") continue;
          for (const row of rows) {
            const id = row[fk.columns[0]];
            if (id) referenced.add(id);
          }
        }
      }
      for (const row of operators.rows) {
        if (referenced.has(row.id) && take("Operator", row)) grew = true;
      }
    }
  }

  return extracted;
}

export function restoreBand(targetCatalog, extracted) {
  const order = insertOrder(targetCatalog);
  for (const table of order) {
    const rows = extracted[table] ?? [];
    targetCatalog.tables[table] ??= {
      columns: rows[0] ? Object.keys(rows[0]) : [],
      primaryKey: targetCatalog.tables[table]?.primaryKey ?? ["id"],
      foreignKeys: targetCatalog.tables[table]?.foreignKeys ?? [],
      rows: []
    };
    for (const row of rows) targetCatalog.tables[table].rows.push(cloneRow(row));
  }
  return targetCatalog;
}

export function insertOrder(catalog) {
  const tables = Object.keys(catalog.tables).filter((name) => !SKIP_TABLES.has(name));
  const remaining = new Set(tables);
  const ordered = [];
  while (remaining.size) {
    const ready = [...remaining].filter((table) =>
      catalog.tables[table].foreignKeys.every((fk) =>
        fk.referencedTable === table || !remaining.has(fk.referencedTable) || SKIP_TABLES.has(fk.referencedTable)
      )
    );
    if (!ready.length) {
      ordered.push(...remaining);
      break;
    }
    ready.sort();
    for (const table of ready) {
      remaining.delete(table);
      ordered.push(table);
    }
  }
  return ordered;
}

export function countExtract(extracted) {
  return Object.fromEntries(
    Object.entries(extracted)
      .map(([table, rows]) => [table, rows.length])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

export function verifyBandIsolation(catalog, artistId) {
  const leaks = [];
  for (const [table, meta] of Object.entries(catalog.tables)) {
    if (SKIP_TABLES.has(table) || table === "Operator") continue;
    if (table === "Artist") {
      const foreign = meta.rows.filter((row) => row.id !== artistId);
      if (foreign.length) leaks.push({ table, count: foreign.length });
      continue;
    }
    if (meta.columns.includes("artistId")) {
      const foreign = meta.rows.filter((row) => row.artistId !== artistId);
      if (foreign.length) leaks.push({ table, count: foreign.length });
    }
  }
  return leaks;
}

export function verifyParity(sourceCounts, restoredCounts) {
  const tables = new Set([...Object.keys(sourceCounts), ...Object.keys(restoredCounts)]);
  const mismatches = [];
  for (const table of tables) {
    if ((sourceCounts[table] ?? 0) !== (restoredCounts[table] ?? 0)) {
      mismatches.push({ table, source: sourceCounts[table] ?? 0, restored: restoredCounts[table] ?? 0 });
    }
  }
  return mismatches;
}

export function emptyCatalogLike(catalog) {
  const tables = {};
  for (const [name, meta] of Object.entries(catalog.tables)) {
    tables[name] = { ...meta, rows: [] };
  }
  return { tables };
}

export async function loadPgCatalog(client) {
  const tablesResult = await client.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  const tables = {};
  for (const { table_name: table } of tablesResult.rows) {
    if (SKIP_TABLES.has(table)) continue;
    const columns = (await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
      [table]
    )).rows.map((row) => row.column_name);
    const pk = (await client.query(
      `SELECT kcu.column_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
       WHERE tc.table_schema = 'public' AND tc.table_name = $1 AND tc.constraint_type = 'PRIMARY KEY'
       ORDER BY kcu.ordinal_position`,
      [table]
    )).rows.map((row) => row.column_name);
    const fkRows = (await client.query(
      `SELECT
         kcu.constraint_name,
         kcu.column_name,
         ccu.table_name AS referenced_table,
         ccu.column_name AS referenced_column,
         kcu.ordinal_position
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
       WHERE tc.table_schema = 'public' AND tc.table_name = $1 AND tc.constraint_type = 'FOREIGN KEY'
       ORDER BY kcu.constraint_name, kcu.ordinal_position`,
      [table]
    )).rows;
    const grouped = new Map();
    for (const row of fkRows) {
      const current = grouped.get(row.constraint_name) ?? {
        columns: [],
        referencedTable: row.referenced_table,
        referencedColumns: []
      };
      current.columns.push(row.column_name);
      current.referencedColumns.push(row.referenced_column);
      grouped.set(row.constraint_name, current);
    }
    const rows = (await client.query(`SELECT * FROM ${quoteIdent(table)}`)).rows;
    tables[table] = {
      columns,
      primaryKey: pk.length ? pk : columns.slice(0, 1),
      foreignKeys: [...grouped.values()],
      rows
    };
  }
  return { tables };
}

function serializeValue(value) {
  if (value !== null && typeof value === "object" && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    return JSON.stringify(value);
  }
  return value;
}

export async function restorePgCatalog(client, catalog, extracted) {
  const order = insertOrder(catalog);
  await client.query("BEGIN");
  try {
    for (const table of order) {
      const rows = extracted[table] ?? [];
      if (!rows.length) continue;
      const columns = catalog.tables[table].columns;
      for (const row of rows) {
        const values = columns.map((column) => serializeValue(row[column]));
        const placeholders = columns.map((_, index) => `$${index + 1}`);
        await client.query(
          `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(", ")}) VALUES (${placeholders.join(", ")})`,
          values
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function runBandDrill({
  artistId,
  sourceUrl = process.env.DATABASE_URL,
  restoreUrl = process.env.STORYBOARD_RESTORE_DATABASE_URL,
  restore = false
} = {}) {
  if (!sourceUrl) throw new Error("DATABASE_URL is required");
  const source = new pg.Client({ connectionString: sourceUrl });
  await source.connect();
  try {
    const catalog = await loadPgCatalog(source);
    const extracted = extractBand(catalog, artistId);
    const sourceCounts = countExtract(extracted);
    const scratch = restoreBand(emptyCatalogLike(catalog), extracted);
    const restoredCounts = countExtract(
      Object.fromEntries(Object.entries(scratch.tables).map(([table, meta]) => [table, meta.rows]))
    );
    const mismatches = verifyParity(sourceCounts, restoredCounts);
    const leaks = verifyBandIsolation(scratch, artistId);
    if (mismatches.length || leaks.length) {
      throw new Error("One band drill failed parity or isolation checks");
    }
    if (restore) {
      if (!restoreUrl) throw new Error("STORYBOARD_RESTORE_DATABASE_URL is required for restore");
      const targetName = new URL(restoreUrl).pathname.slice(1);
      if (!/^storyboard_restore_test_[a-z0-9_]+$/.test(targetName)) {
        throw new Error("Restore target must be named storyboard_restore_test_<label>");
      }
      const target = new pg.Client({ connectionString: restoreUrl });
      await target.connect();
      try {
        const targetCatalog = await loadPgCatalog(target);
        await restorePgCatalog(target, targetCatalog, extracted);
        const after = await loadPgCatalog(target);
        const liveLeaks = verifyBandIsolation(after, artistId);
        const liveCounts = countExtract(
          Object.fromEntries(
            Object.entries(after.tables)
              .filter(([, meta]) => meta.rows.length)
              .map(([table, meta]) => [table, meta.rows])
          )
        );
        const liveMismatch = verifyParity(sourceCounts, liveCounts);
        if (liveLeaks.length || liveMismatch.length) {
          throw new Error("Scratch restore failed parity or isolation checks");
        }
      } finally {
        await target.end();
      }
    }
    return { artistId, tables: Object.keys(sourceCounts).length, counts: sourceCounts, restore };
  } finally {
    await source.end();
  }
}

const isDirect = process.argv[1] && fileURLToPathSafe(process.argv[1]).endsWith("band-extract-restore.mjs");
if (isDirect) {
  try {
    const options = parseBandDrillArgs(process.argv.slice(2));
    const result = await runBandDrill({ artistId: options.artistId, restore: options.restore });
    console.log(`One band drill ${result.restore ? "restored" : "dry run"} for ${result.tables} tables.`);
  } catch (error) {
    console.error(`One band drill refused or failed: ${error.message}`);
    process.exitCode = 1;
  }
}

function fileURLToPathSafe(value) {
  try {
    return value.startsWith("file:") ? new URL(value).pathname : value;
  } catch {
    return value;
  }
}
