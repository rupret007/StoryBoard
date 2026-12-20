import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dashboard = readFileSync(join(root, "src/app/(app)/dashboard/page.tsx"), "utf8");

import { elements, loadWebModule } from "./component-harness.mjs";

async function renderHome(payload) {
  const requests = [];
  const { default: DashboardPage } = loadWebModule("../src/app/(app)/dashboard/page.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span", MetricStat: "div", PageHeader: "header", SurfaceCard: "section" },
      "next/link": { default: "a" },
      "@/components/first-run-checklist": { GetStartedCard: "setup" },
      "@/lib/api-server": {
        serverBandAccess: async () => {
          requests.push("session");
          return { artistId: "a", memberships: [], isOwner: true, role: "owner" };
        },
        serverApiFetch: async (path, options) => {
          requests.push([path, options.artistId, options.cache]);
          return payload;
        }
      },
      "./home-hub": { HomeHub: "hub" },
      "./today-card": { TodayCard: "today" },
      "./coming-up-card": { ComingUpCard: "week" },
      "./networking-leads-card": { NetworkingLeadsCard: "networking" },
      "./whats-working-card": { WhatsWorkingCard: "working" },
      "./who-we-pitched": { WhoWePitched: "pitches" },
      "./next-show-readiness": { NextShowReadiness: "readiness", NextShowEmpty: "empty" },
      "./bandmate-quick-start": { BandmateQuickStart: "quick-start" }
    }
  });
  const tree = await DashboardPage();
  assert.deepEqual(requests, ["session", ["/dashboard/home", "a", "no-store"]]);
  return elements(tree);
}

test("Home keeps working cards on partial failure and has no follow-up show requests", async () => {
  const tree = await renderHome({
    artistId: "a", tasks: [], readiness: { eventId: "show" },
    bandWeek: { nextShow: { id: "show", startsAt: "2040-01-01T10:00:00Z" } },
    setupStatus: { artistId: "a" }, today: null, stats: null, summary: null
  });
  assert.ok(tree.some(({ props }) => props["data-testid"] === "dashboard-loaded"));
  assert.ok(tree.some(({ type }) => type === "setup"));
  assert.ok(tree.find(({ type }) => type === "today").props.loadError);
  assert.equal(tree.find(({ type }) => type === "readiness").props.model.eventId, "show");
  assert.ok(tree.some(({ props }) => props.role === "alert" && String(props.children).includes("missing briefing")));
});

test("Home drops an entire foreign response and fails closed when the aggregate is unavailable", async () => {
  for (const payload of [null, { artistId: "b", tasks: [], today: { artistId: "b" }, readiness: { eventId: "other" } }]) {
    const tree = await renderHome(payload);
    assert.ok(tree.some(({ props }) => props["data-testid"] === "dashboard-api-unavailable"));
    assert.equal(tree.find(({ type }) => type === "today").props.today, null);
    assert.ok(!tree.some(({ type }) => type === "readiness"));
  }
});

test("a failed command-center fetch does not claim a quiet or empty workspace", () => {
  assert.match(dashboard, /missing counts are not a quiet band/);
  assert.match(dashboard, /a missing briefing is not a quiet week/);
  assert.match(dashboard, /a missing list is not a clear desk/);
  // The new-band prompt comes only from a successful setup-status read, never from missing counts.
  assert.match(dashboard, /access\?\.isOwner && home\?\.setupStatus/);
  assert.match(dashboard, /const setupCard = setupStatus\?\.role === "owner" \? <GetStartedCard/);
  assert.doesNotMatch(dashboard, /stats\?\.venues === 0/);
  const briefingError = dashboard.indexOf("a missing briefing is not a quiet week");
  const quietWeek = dashboard.indexOf("data looks quiet");
  assert.ok(briefingError > 0, "briefing error copy should exist");
  assert.ok(quietWeek > briefingError, "quiet-week copy must stay behind a successful summary read");
  assert.match(dashboard, /summaryLoadError \?/);
  assert.match(dashboard, /tasksLoadError \?/);
  assert.match(dashboard, /statsLoadError \?/);
});

test("the loaded dashboard and the API-unavailable page carry distinct test ids", () => {
  // Both states render the "Command center" heading; browser tests must tell them apart.
  const unavailable = dashboard.indexOf('data-testid="dashboard-api-unavailable"');
  const loaded = dashboard.indexOf('data-testid="dashboard-loaded"');
  const unavailableBranch = dashboard.indexOf("if (commandCenterUnavailable) {");
  assert.ok(unavailableBranch !== -1 && unavailable > unavailableBranch && loaded > unavailable);
  assert.equal(dashboard.split('data-testid="dashboard-loaded"').length - 1, 1);
});

test("independent hub sections survive failure of each other and of the older dashboard counts", async () => {
  for (const key of ["scorecard", "automation"]) {
    const data = { artistId: "a" };
    const tree = await renderHome({ artistId: "a", [key]: data });
    const hub = tree.find((node) => node.type === "hub");
    assert.equal(hub.props[key], data);
    assert.equal(hub.props[key === "scorecard" ? "automation" : "scorecard"], null);
    assert.ok(tree.indexOf(hub) < tree.findIndex((node) => node.type === "today"));
  }
});
