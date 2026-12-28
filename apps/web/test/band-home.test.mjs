import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const dashboard = read("../src/app/(app)/dashboard/page.tsx");
const card = read("../src/app/(app)/dashboard/coming-up-card.tsx");

test("dashboard loads and renders Coming up above the two-column mobile metrics", () => {
  assert.match(dashboard, /const bandWeek = home\?\.bandWeek/);
  const loaded = dashboard.split('data-testid="dashboard-loaded"')[1];
  assert.match(loaded, /\{setupCard\}[\s\S]*<ComingUpCard week=\{bandWeek\}>\{showDetails\}<\/ComingUpCard>[\s\S]*data-testid="dashboard-metrics"/);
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
  const empty = read("../src/app/(app)/dashboard/next-show-readiness.tsx");
  assert.match(dashboard, /bandWeek && !bandWeek.nextShow \? <NextShowEmpty \/> : null/);
  assert.match(empty, /href="\/operations\?tab=events#ops-add-event"[^>]*>Add a show/);
  assert.match(empty, /href="\/operations"[^>]*>Open Shows/);
  assert.equal((card + empty).match(/>Add a show</g)?.length, 1);
  assert.match(card, /href="\/rehearsals">Plan a rehearsal/);
  assert.match(card, /Couldn't load what's coming up\./);
});

test("Coming up retains one Show Day link when only the schedule loads", async () => {
  const { elements, loadWebModule } = await import("./component-harness.mjs");
  const { ComingUpCard } = loadWebModule("../src/app/(app)/dashboard/coming-up-card.tsx", {
    imports: { "next/link": { default: "a" }, "@storyboard/ui": { SurfaceCard: "section" } }
  });
  const week = { nextShow: { id: "show 1" }, away: [], lowStock: [] };
  const links = (children) => elements(ComingUpCard({ week, children }))
    .filter(({ type, props }) => type === "a" && props.children === "Show Day");
  assert.deepEqual(links(null).map(({ props }) => props.href), ["/show-day?eventId=show%201"]);
  const ready = { type: "a", props: { href: "/show-day?eventId=show%201", children: "Show Day" } };
  assert.deepEqual(links(ready), [ready]);
});
