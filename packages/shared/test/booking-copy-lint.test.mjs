import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const root = join(dir, "..", "..", "..");
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const lint = shared.bookingCopyLintViolations;

test("the copy lint catches covers and originals wording", () => {
  for (const text of ["We play covers.", "A cover band from Example City", "all originals", "Original music only", "cover songs and original songs"]) {
    assert.notDeepEqual(lint(text), [], text);
  }
  for (const text of ["Booking inquiry — Stalemate", "We play live in Example City", "Cover charge is $10", "the original date", "UTC padding covers local dates"]) {
    if (text === "UTC padding covers local dates") assert.deepEqual(lint(text), ["covers"]);
    else assert.deepEqual(lint(text), [], text);
  }
});

test("Stalemate's built-in booking templates and voice never use covers or originals wording", () => {
  const values = Object.fromEntries(shared.bookingTemplateVariables.map((name) => [name, ""]));
  values.artistName = "Stalemate";
  values.prospectName = "Example Hall";
  values.contactName = "Example Booker";
  const templates = [...shared.starterPitchTemplates.map(({ bodyTemplate }) => bodyTemplate), shared.BOOKING_FINAL_FOLLOW_UP_TEMPLATE];
  for (const template of templates) {
    assert.deepEqual(lint(template), [], template.slice(0, 40));
    assert.deepEqual(lint(shared.renderBookingPitchText(template, values)), []);
  }
  const voice = JSON.stringify(shared.STALEMATE_VOICE);
  assert.deepEqual(lint(voice), [], "Stalemate's social voice");
});

/** String literals only, so code comments do not count as copy. */
function stringLiterals(source) {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
  return [...withoutComments.matchAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g)].map(([text]) => text);
}

function files(path) {
  const stat = statSync(path);
  if (stat.isFile()) return [path];
  return readdirSync(path).flatMap((name) => name === "generated" || name === "node_modules" ? [] : files(join(path, name)))
    .filter((file) => /\.(ts|tsx|mjs)$/.test(file));
}

test("outgoing booking copy in the source has no covers or originals wording", () => {
  // Every place that writes booking text a venue could read. Rad Dad's own social
  // voice (packages/shared/src/social/voice.ts) is band-specific and checked above
  // only for Stalemate.
  const sources = [
    "apps/api/src/booking", "apps/api/src/booking-agent", "apps/api/src/grokbot", "apps/api/src/epk",
    "packages/shared/src/schemas/booking-acquisition.ts", "packages/shared/src/booking-cadence.ts",
    "packages/shared/src/epk.ts", "packages/shared/src/catalog-import.ts",
    "apps/api/src/manager-today", "packages/shared/src/manager-today.ts", "apps/web/src/app/(app)/dashboard/today-card.tsx",
    "packages/shared/src/reply-triage.ts", "packages/shared/src/reply-intent.ts", "apps/web/src/app/(app)/booking-inbox/reply-triage-panel.tsx",
    "packages/shared/src/reply-voice.ts", "apps/api/src/booking/reply-voice.service.ts", "apps/web/src/app/(app)/booking-inbox/reply-voice-card.tsx",
    "packages/shared/src/logged-reply.ts", "apps/api/src/booking/logged-replies.service.ts", "apps/web/src/app/(app)/booking-inbox/log-reply-card.tsx",
    "packages/shared/src/quiet-venue.ts", "apps/api/src/booking/quiet-venues.service.ts", "apps/web/src/app/(app)/booking-inbox/quiet-venues-card.tsx",
    "packages/shared/src/weekend-board.ts", "apps/api/src/booking/weekend-board.service.ts", "apps/web/src/app/(app)/booking-campaigns/weekend-board-card.tsx",
    "packages/shared/src/trip-routing.ts", "apps/api/src/booking/trip-routes.service.ts", "apps/web/src/app/(app)/booking-campaigns/trip-routes-card.tsx",
    "packages/shared/src/booking-next-action.ts", "apps/api/src/booking/booking-next-actions.service.ts", "apps/web/src/app/(app)/booking-inbox/booking-next-actions-card.tsx",
    "packages/shared/src/post-show-settle.ts",
    "packages/shared/src/booking-organization.ts", "apps/api/src/venues/booking-organizations.service.ts", "apps/web/src/app/(app)/venues/organizations-card.tsx",
    "packages/shared/src/short-notice.ts", "apps/api/src/booking/short-notice.service.ts", "apps/web/src/app/(app)/booking-campaigns/short-notice-card.tsx",
    "packages/shared/src/band-rules.ts", "apps/web/src/app/(app)/band/band-rules-card.tsx",
    "packages/shared/src/booking-holds.ts", "apps/web/src/app/(app)/booking/holds-panel.tsx",
    "packages/shared/src/deal-flow.ts", "apps/web/src/app/(app)/booking-inbox/deal-flow-panel.tsx", "packages/shared/src/offer-check.ts", "packages/shared/src/offer-net.ts",
    "packages/shared/src/approval-quick.ts", "apps/web/src/app/(app)/approvals/quick",
    "packages/shared/src/approval-preview.ts", "apps/web/src/app/(app)/approvals/approval-email-preview.tsx", "apps/web/src/app/(app)/booking-inbox/reply-read-facts.tsx",
    "packages/shared/src/venue-do-not-contact.ts", "apps/web/src/app/(app)/venues/venue-do-not-contact.tsx", "apps/api/src/booking/venue-do-not-contact.ts",
    "packages/shared/src/settlement-sheet.ts", "apps/web/src/app/(app)/operations/settlement-sheet-card.tsx", "apps/api/src/operations/settlement-sheet.service.ts",
    "packages/shared/src/member-payouts.ts", "apps/web/src/app/(app)/operations/payouts-card.tsx", "apps/api/src/member-payouts",
    "packages/shared/src/venue-relationship.ts", "apps/web/src/app/(app)/venues/venue-relationship-card.tsx", "apps/api/src/venues/venue-relationship.service.ts",
    "packages/shared/src/grokbot-handoff.ts", "apps/web/src/app/(app)/grok-bot", "apps/web/src/components/ask-grok-bot.tsx", "apps/api/src/grokbot/grokbot-escalations.service.ts",
    "packages/shared/src/today-feedback.ts", "apps/api/src/manager-today/manager-today-feedback.service.ts", "apps/api/src/manager-today/manager-digest.service.ts", "apps/web/src/app/(app)/digest/page.tsx",
    "packages/shared/src/weekly-manager-report.ts", "apps/web/src/app/(app)/digest/weekly-report-email.tsx",
    "packages/shared/src/advance-packet.ts", "apps/web/src/app/(app)/operations/advance-packet-card.tsx", "apps/api/src/operations/advance-packet.service.ts",
    "packages/shared/src/venue-targets.ts", "packages/shared/src/venue-fit-score.ts", "packages/shared/src/outcome-learning.ts", "apps/web/src/app/(app)/booking-campaigns/outcome-learning-card.tsx", "apps/web/src/app/(app)/venues/venue-targets-card.tsx", "apps/api/src/venues/venue-targets.service.ts",
    "apps/web/src/app/(app)/dashboard/whats-working-card.tsx", "apps/api/src/manager/manager-outcome-evaluation.ts",
    "packages/shared/src/google-connect-notice.ts", "apps/web/src/components/google-connect-notice.tsx",
    "scripts/seed-demo.mjs"
  ];
  const hits = [];
  for (const source of sources) {
    for (const file of files(join(root, source))) {
      for (const literal of stringLiterals(readFileSync(file, "utf8"))) {
        const found = lint(literal);
        if (found.length) hits.push(`${relative(root, file)}: ${found.join(", ")}`);
      }
    }
  }
  assert.deepEqual(hits, []);
});
