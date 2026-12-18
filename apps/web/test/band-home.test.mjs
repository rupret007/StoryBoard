import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const dashboard = read("../src/app/(app)/dashboard/page.tsx");
const card = read("../src/app/(app)/dashboard/coming-up-card.tsx");

test("dashboard loads and renders Coming up above the two-column mobile metrics", () => {
  assert.match(dashboard, /serverApiFetch<DashboardBandWeek>\("\/dashboard\/band-week", \{ cache: "no-store" \}\)/);
  const loaded = dashboard.split('data-testid="dashboard-loaded"')[1];
  assert.match(loaded, /\{setupCard\}[\s\S]*<ComingUpCard week=\{bandWeek\} \/>[\s\S]*data-testid="dashboard-metrics"/);
  assert.ok(loaded.indexOf("<ComingUpCard") < loaded.indexOf('data-testid="dashboard-metrics"'));
  assert.match(dashboard, /data-testid="dashboard-metrics" className="grid grid-cols-2 /);
  assert.match(card, /formatRecordedShowTime\(event.startsAt, event.timezone\)/);
  assert.ok(card.includes('/operations/events/${week.nextShow.id}'));
  assert.match(card, /href="\/calendar"/);
  assert.match(card, /href="\/operations#merch"/);
  assert.match(card, /href="\/operations\?tab=deals"/);
  assert.match(card, /href="\/tasks"/);
  assert.match(card, /const row = "flex min-h-11 /);
});

test("Coming up separates unavailable and empty schedules and links to planning", () => {
  assert.match(card, /week \? \(/);
  assert.match(card, /!week.nextShow && !week.nextRehearsal && week.away.length === 0/);
  assert.match(card, /Nothing scheduled in the next two weeks\./);
  assert.match(card, /href="\/operations">Add a show/);
  assert.match(card, /href="\/rehearsals">Plan a rehearsal/);
  assert.match(card, /Couldn't load what's coming up\./);
});
