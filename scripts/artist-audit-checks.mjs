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
  }
  checks.push(...edgeChecks(models, false));
  if (!checks.some(({ relation }) => relation === "Contact.venue → Venue")) throw new Error("Missing Prisma relation metadata");
  return checks;
}

/**
 * Models owned through a required relation chain.
 * `parent` must be one of the relation field names `classifyModel` reports
 * as resolvable, and is the canonical hub `indirectArtistChecks` cross-checks
 * every sibling relation against.
 */
export const INDIRECT_MODELS = {
  ManagerRecommendation: { parent: "managerRun", reason: "Owned by the ManagerRun that produced it" },
  ManagerMessage: { parent: "conversation", reason: "Owned by its ManagerConversation; managerRun is an optional second parent" },
  BookingAdvisorRecommendation: { parent: "advisorRun", reason: "Owned by the BookingAdvisorRun that produced it" },
  BookingAdvisorFeedback: { parent: "advisorRun", reason: "Owned by the BookingAdvisorRun it rates" },
  BookingCampaignRecipient: { parent: "campaign", reason: "Owned by its BookingCampaign; prospect/contact/opportunity/followUpTask are cross-checked siblings" },
  EventParticipant: { parent: "event", reason: "Owned by its BandEvent" },
  EventScheduleItem: { parent: "event", reason: "Owned by its BandEvent" },
  SetlistItem: { parent: "setlist", reason: "Owned by its Setlist; song is a cross-checked sibling" },
  DealMemo: { parent: "dealOffer", reason: "Owned by its DealOffer" },
  MemberSplit: { parent: "settlement", reason: "Owned by its Settlement; bandMember is a cross-checked sibling" },
  SocialPostTarget: { parent: "post", reason: "Owned by its SocialPost; account is a cross-checked sibling" },
  SocialReplyDraft: { parent: "inboxItem", reason: "Owned by its SocialInboxItem" },
  NetworkConnectionVenue: { parent: "connection", reason: "Owned by its NetworkConnection; venue is a cross-checked sibling" }
};

const relations = model => model.fields.filter(f => f.relationFromFields?.length);
const required = (model, fk) => fk.relationFromFields.every(key => field(model, key)?.isRequired);

// Return the ordered FK path to the canonical artistId, or null for global models.
function owner(models, name, seen = new Set()) {
  const model = models[name];
  if (field(model, "artistId")) return [];
  if (seen.has(name)) return null;
  const parent = INDIRECT_MODELS[name]?.parent;
  const candidates = [];
  for (const fk of relations(model)) {
    if (parent && fk.name !== parent) continue;
    const tail = owner(models, fk.type, new Set([...seen, name]));
    if (tail) candidates.push([fk, ...tail]);
  }
  if (!parent && !candidates.length) return null;
  const mandatory = candidates.filter(([fk]) => required(model, fk));
  if (mandatory.length !== 1) throw new Error(`Declare one required ownership parent for ${name}`);
  return mandatory[0];
}

export function classifyModel(models, name) {
  if (!models[name]) return null;
  const path = owner(models, name);
  if (!path) return { kind: "unresolved" };
  return path.length ? { kind: "indirect", parents: [path[0].name] } : { kind: "direct" };
}

function edgeChecks(models, indirect) {
  const checks = [];
  for (const [name, model] of Object.entries(models)) {
    const path = owner(models, name);
    if (!path || Boolean(path.length) !== indirect) continue;
    const id = column(model, field(model, "id") ? "id" : indirect ? path[0].relationFromFields[0] : "artistId");
    for (const fk of relations(model)) {
      if (fk === path[0]) continue;
      const targetPath = owner(models, fk.type);
      if (!targetPath) continue;
      const joins = [];
      function resolve(chain, prefix) {
        let alias = "r", current = model;
        for (const [index, edge] of chain.entries()) {
          const next = prefix + index, target = models[edge.type];
          const on = edge.relationFromFields.map((key, i) =>
            `${alias}.${column(current, key)} = ${next}.${column(target, edge.relationToFields[i])}`).join(" AND ");
          joins.push(`JOIN ${quote(target.dbName ?? edge.type)} ${next} ON ${on}`);
          current = target;
          alias = next;
        }
        return `${alias}.${column(current, "artistId")}`;
      }
      const left = resolve(path, "h"), right = resolve([fk, ...targetPath], "t");
      const target = models[fk.type];
      const related = column(target, field(target, "id") ? "id" : fk.relationToFields[0]);
      checks.push({
        relation: indirect ? `${name}.${path[0].name} ↔ ${name}.${fk.name} (indirect ownership)` : `${name}.${fk.name} → ${fk.type}`,
        query: `SELECT r.${id} AS "recordId", ${left} AS "recordArtistId",
                       t0.${related} AS "relatedId", ${right} AS "relatedArtistId"
                FROM ${quote(model.dbName ?? name)} r ${joins.join(" ")}
                WHERE ${left} IS DISTINCT FROM ${right}`
      });
    }
  }
  return checks;
}

export function indirectArtistChecks(models) {
  return edgeChecks(models, true);
}
