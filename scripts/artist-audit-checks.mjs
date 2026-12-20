import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function schemaModels() {
  const dir = mkdtempSync(join(tmpdir(), "artist-audit-"));
  try {
    const schema = join(dir, "schema.prisma");
    const source = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
    const provider = fileURLToPath(new URL("artist-audit-generator.mjs", import.meta.url));
    writeFileSync(schema, source + `
generator artistAudit {
  provider = ${JSON.stringify('node "' + provider + '"')}
  output = "./models.json"
}
`);
    execFileSync(process.execPath, [fileURLToPath(new URL("../node_modules/prisma/build/index.js", import.meta.url)),
      "generate", "--schema", schema, "--generator", "artistAudit"], { stdio: "inherit" });
    return JSON.parse(readFileSync(join(dir, "models.json"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const field = (model, name) => model.fields.find((f) => f.name === name);
const column = (model, name) => quote(field(model, name).dbName ?? name);

export function artistChecks(models) {
  const checks = [];
  for (const [name, model] of Object.entries(models)) {
    if (!field(model, "artistId")) continue;
    const artist = column(model, "artistId");
    const id = column(model, field(model, "id") ? "id" : "artistId");
    const table = quote(model.dbName ?? name);
    // Include models with only an Artist FK and nullable platform audit rows.
    checks.push({
      relation: name + ".artistId → Artist",
      query: `SELECT r.${id} AS "recordId", r.${artist} AS "recordArtistId"
              FROM ${table} r LEFT JOIN "Artist" a ON a."id" = r.${artist}
              WHERE r.${artist} IS NOT NULL AND a."id" IS NULL`
    });
    for (const fk of model.fields) {
      if (!fk.relationFromFields?.length) continue;
      const target = models[fk.type];
      if (!field(target, "artistId")) continue;
      const joinOn = fk.relationFromFields.map((key, i) =>
        `r.${column(model, key)} = t.${column(target, fk.relationToFields[i])}`).join(" AND ");
      const relatedArtist = column(target, "artistId");
      checks.push({
        relation: `${name}.${fk.name} → ${fk.type}`,
        query: `SELECT r.${id} AS "recordId", r.${artist} AS "recordArtistId",
                       r.${column(model, fk.relationFromFields[0])} AS "relatedId", t.${relatedArtist} AS "relatedArtistId"
                FROM ${table} r JOIN ${quote(target.dbName ?? fk.type)} t ON ${joinOn}
                WHERE r.${artist} IS DISTINCT FROM t.${relatedArtist}`
      });
    }
  }
  if (!checks.some(({ relation }) => relation === "Contact.venue → Venue")) throw new Error("Missing Prisma relation metadata");
  return checks;
}
