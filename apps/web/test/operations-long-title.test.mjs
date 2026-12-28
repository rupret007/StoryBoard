import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "src/app/(app)/operations/operations-client.tsx"), "utf8");
const settlementRow = readFileSync(join(root, "src/app/(app)/operations/settlement-row.tsx"), "utf8");
const showControl = readFileSync(join(root, "src/app/(app)/operations/operations-show-control.tsx"), "utf8");

test("event cards and settlement rows let unbroken titles wrap inside the phone viewport", () => {
  assert.match(client, /<div className="min-w-0"><p className="font-medium \[overflow-wrap:anywhere\]">\{event\.title\}<\/p>/);
  assert.match(settlementRow, /<div className="min-w-0 flex-1"><p className="font-medium \[overflow-wrap:anywhere\]">\{settlement\.event\.title\}<\/p>/);
});

test("the show-control posture cards can shrink and wrap long show titles", () => {
  assert.match(showControl, /ops-show-control-posture" className="mt-3 grid gap-3 lg:grid-cols-3 \[&>\*\]:min-w-0"/);
  const { OperationsShowControl } = loadWebModule("../src/app/(app)/operations/operations-show-control.tsx", {
    globals: { URL },
    imports: { "@storyboard/ui": { SurfaceCard: "article", Badge: "span" } }
  });
  const title = "LongShowTitle".repeat(16);
  const gig = { id: "gig", status: "confirmed", type: "gig", title, startsAt: "2099-05-01T00:00:00Z" };
  for (const [eventsAvailable, events, heading] of [
    [false, [gig], "Show data unavailable"], [true, [], "No upcoming shows"], [true, [gig], title]
  ]) {
    const html = renderToStaticMarkup(OperationsShowControl({
      accessState: "manage", eventsAvailable, readinessAvailable: true, bookingsAvailable: true, setlistsAvailable: true,
      events, readiness: [], bookings: [], setlists: [], invoices: [], settlements: []
    }));
    assert.match(html, /<div class="min-w-0 [^"]*\[overflow-wrap:anywhere\]">/);
    assert.equal(html.match(/<h2 [^>]*\[overflow-wrap:anywhere\]">([^<]+)<\/h2>/)?.[1], heading);
    if (heading === title) {
      assert.match(html, /No setlist assigned/);
      assert.equal(html.split(title).length, 2, "The missing setlist line must not repeat a long title");
    }
  }
});
