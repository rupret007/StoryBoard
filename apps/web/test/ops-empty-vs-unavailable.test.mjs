import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(root, "src/app/(app)/operations/page.tsx"), "utf8");
const summary = readFileSync(join(root, "src/app/(app)/operations/operations-show-control.tsx"), "utf8");
const client = readFileSync(join(root, "src/app/(app)/operations/operations-client.tsx"), "utf8");

test("operations tracks whether projects loaded instead of treating a rejected list as empty", () => {
  assert.match(page, /let projectsAvailable = false/);
  assert.match(page, /projectsAvailable = true/);
  assert.match(page, /projectsAvailable=\{projectsAvailable\}/);
});

test("Events and Projects empty states require a successful load", () => {
  assert.match(client, /function Events\(\{ eventsAvailable,/);
  assert.match(client, /!eventsAvailable \? <p role="alert"/);
  assert.match(client, /const emptyCalendar = eventsAvailable && events\.length === 0/);
  assert.match(client, /id=\{emptyCalendar \? "upcoming-shows" : undefined\}[^>]*>Add an event/);
  assert.match(client, /!emptyCalendar && <SurfaceCard[^>]*>\s*<h2 id="upcoming-shows"/);
  assert.match(summary, /document\.getElementById\("ops-add-event"\)\?\.scrollIntoView/);
  assert.doesNotMatch(client, /No events yet|href="#ops-add-event">Add an event/);
  assert.match(client, /Events could not be loaded/);
  assert.match(client, /function Projects\(\{ projectsAvailable,/);
  assert.match(client, /projectsAvailable \? <EmptyState title="No projects"/);
  assert.match(client, /Projects could not be loaded/);
  assert.doesNotMatch(client, /\{!events\.length \? <EmptyState title="No events yet"/);
  assert.doesNotMatch(client, /\{!projects\.length \? <EmptyState title="No projects"/);
});

test("Shows names the empty schedule once and offers one way to reach the event form only after a successful load", () => {
  const operations = "../src/app/(app)/operations";
  const imports = {
    "@storyboard/ui": { Badge: "span", SurfaceCard: "section", EmptyState: ({ title, action }) => [title, action] },
    "next/navigation": { useRouter: () => ({}) },
    "@/lib/api": {}
  };
  const { OperationsClient } = loadWebModule(`${operations}/operations-client.tsx`, {
    imports: {
      ...imports,
      "./operations-show-control": loadWebModule(`${operations}/operations-show-control.tsx`, { imports, globals: { URL } }),
      "./time-off": { TimeOff: () => null },
      "./ledger-card": {}, "./settlement-sheet-card": {}, "./payouts-card": {}, "./advance-packet-card": {},
      "./settlement-row": {}, "./my-availability": {}, "./catalog-import-form": {}, "./setlist-builder": {}
    }
  });
  const render = (eventsAvailable, accessState) => renderToStaticMarkup(createElement(OperationsClient, {
    artistId: "band", accessState, eventsAvailable, readinessAvailable: true, bookingsAvailable: true,
    eventTimeZones: { defaultZone: "America/Chicago", choices: [] }, setlistsAvailable: true,
    initialEvents: [], initialReadiness: [], initialSetlists: [], initialBookings: [],
    initialInvoices: [], initialSettlements: [], contacts: [], venues: [], members: []
  }));
  const empty = render(true, "manage");
  assert.doesNotMatch(empty, /One clear next move|Do this next|will not invent|will not send a pitch|a person still books|No events yet|Add a dated draft/);
  assert.match(empty, /<h2[^>]*>No upcoming shows<.*<button[^>]*>Add an event<.*id="ops-add-event"/);
  assert.equal(empty.match(/No upcoming/gi)?.length, 1);
  assert.equal(empty.match(/<(?:a|button) [^>]*>Add an event</g)?.length, 1);
  const failed = render(false, "unavailable");
  assert.match(failed, /Events could not be loaded/);
  for (const html of [failed, render(true, "read_only")]) {
    assert.doesNotMatch(html, /<(?:a|button) [^>]*>Add an event</);
  }
  assert.doesNotMatch(failed, /No upcoming shows|No events yet/);
});
