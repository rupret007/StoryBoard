import assert from "node:assert/strict";
import test from "node:test";
import { MANAGER_TODAY_LIMIT, rankManagerToday } from "@storyboard/shared";
import * as bandManagerView from "../src/lib/band-manager-view.ts";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import { loadTodayMarks, todayReact } from "./today-marks-harness.mjs";

const at = "2030-06-16T02:00:00.000Z";
const example = (kind, patch) => ({
  kind, key: kind, title: "Example item", detail: "Review the recorded work.", dueOn: "2030-06-15", href: "/tasks", ...patch
});
const first = { artistId: "example-band-a", artistName: "Example Band" };
const second = { artistId: "example-band-b", artistName: "Example Duo" };
const list = (band, canPrepare, candidates) => ({
  ...rankManagerToday(candidates), artistId: band.artistId, canPrepare, generatedAt: at, hidden: []
});
const tick = () => new Promise(setImmediate);
const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((value) => typeof value === "string")).join(" ");

function mount(nodes, respond) {
  let mounted;
  const calls = [];
  const locations = [];
  const api = (artistId) => async (path, init) => {
    calls.push({ artistId, path, json: init.json });
    return respond?.(artistId, path) ?? {};
  };
  const doubles = {
    "@/lib/api": { apiFetch: api(null), scopedApiFetch: api },
    "@/components/mobile/UndoToastProvider": { showUndoToast() { return null; } }
  };
  const { TodayCard } = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span", SurfaceCard: "section" },
      "lucide-react": { ArrowRight: "svg", ListChecks: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/band-manager-view": bandManagerView,
      "@/components/mobile/BottomSheet": { BottomSheet: "div" },
      ...doubles,
      "./today-marks": loadTodayMarks(doubles),
      react: todayReact(() => mounted)
    },
    globals: { window: { location: { assign: (href) => locations.push(href) } } }
  });
  mounted = mountComponent(TodayCard);
  const today = { ...nodes[0].list, scope: { activeArtistId: first.artistId, bands: nodes, contextUnavailable: false } };
  return { render: () => mounted.render({ today, loadError: false }), calls, locations };
}

test("Today ranks both bands, shows their due days and switches to the destination band on open", async () => {
  const secondHref = "/booking-inbox#reply-example-reply";
  const ui = mount([
    { ...first, list: list(first, true, [example("overdue_tasks", { title: "Example task" })]) },
    { ...second, list: list(second, false, [example("venue_replies", { href: secondHref, title: "Read the venue reply" })]) }
  ]);
  const rows = elements(ui.render()).filter(({ type }) => type === "li");
  assert.equal(rows.length, 2);
  assert.match(text(rows[0]), /Read the venue reply/);
  assert.match(text(rows[0]), /Example Duo/);
  assert.match(text(rows[0]), /Jun 15, 2030/);
  assert.equal(elements(rows[0]).some(({ type }) => type === "select"), false);
  elements(rows[0]).find(({ type }) => type === "button").props.onClick();
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls)), [{
    artistId: null, path: "/auth/session/artist", json: { artistId: second.artistId }
  }]);
  assert.deepEqual(ui.locations, [secondHref]);

  const filter = elements(ui.render()).find((node) => node.type === "button" && text(node) === "Example Band");
  filter.props.onClick();
  const filtered = elements(ui.render()).filter(({ type }) => type === "li");
  assert.equal(filtered.length, 1);
  assert.match(text(filtered[0]), /Example task/);
});

test("filtering Today to the active band restores the held show's review link below the all-band cutoff", () => {
  const href = "/booking?opportunity=example-hold#opportunity-example-hold";
  const ui = mount([
    { ...first, list: list(first, true, [example("hold_expiring", { href, title: "Show on hold: Example held show" })]) },
    { ...second, list: list(second, true, Array.from({ length: MANAGER_TODAY_LIMIT }, (_, index) =>
      example("offer_waiting", { key: `offer_waiting:${index}` }))) }
  ]);

  const allBands = ui.render();
  assert.equal(elements(allBands).some(({ props }) => props?.href === href), false);
  const filter = elements(allBands).find((node) => node.type === "button" && text(node) === "Example Band");
  filter.props.onClick();

  const row = elements(ui.render()).find(({ type }) => type === "li");
  assert.match(text(row), /Show on hold: Example held show/);
  const link = elements(row).find(({ type }) => type === "a");
  assert.match(text(link), /Review and confirm show/);
  assert.equal(link.props.href, href);
});

test("prepare goes straight to an exact approval in the originating band", async () => {
  const ui = mount([
    { ...first, list: list(first, true, []) },
    { ...second, list: list(second, true, [example("follow_ups_due", {
      title: "Follow up with 1 venue", action: { type: "prepare_follow_ups", label: "Prepare follow-up" }
    })]) }
  ], (_, path) => path === "/manager/today/prepare" ? { message: "Saved for approval.", approvalIds: ["example-approval"] } : {});
  elements(ui.render()).find(({ type, props }) => type === "button" && text({ props }).includes("Prepare follow-up")).props.onClick();
  await tick();
  assert.equal(ui.calls[0].artistId, second.artistId);
  assert.equal(ui.calls[0].path, "/manager/today/prepare");
  elements(ui.render()).find(({ type, props }) => type === "button" && text({ props }).includes("Open prepared approval")).props.onClick();
  await tick();
  assert.deepEqual(ui.locations, ["/approvals#approval-example-approval"]);
});

test("one band's error does not hide the other band or claim it has no work", () => {
  const ui = mount([
    { ...first, list: list(first, false, []) },
    { ...second, list: null }
  ]);
  const view = ui.render();
  assert.match(text(elements(view).find(({ props }) => props?.role === "alert")), /Example Duo/);
  assert.match(text(view), /Nothing is due in the bands that loaded/);
});

test("Needs you appears before Coming up and Who we pitched on Home", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../src/app/(app)/dashboard/page.tsx", import.meta.url), "utf8").split('data-testid="dashboard-loaded"')[1];
  assert.match(page, /<TodayCard today=\{today\} loadError=\{todayLoadError\} nextShows=\{nextShows\} \/>\s*\{readiness \? <NextShowReadiness model=\{readiness\} \/> : <NextShowEmpty \/>\}\s*<ComingUpCard week=\{bandWeek\} \/>\s*<WhoWePitched campaigns=\{pitches\} loadError=\{pitchesLoadError\} bandKnown=\{Boolean\(activeBandId\)\} \/>/);
  assert.match(page, /title="More numbers & tools"/);
  assert.ok(page.indexOf('title="More numbers & tools"') < page.indexOf('data-testid="dashboard-metrics"'));
});

test("the dashboard loads other lists with the artist header and keeps unavailable bands visible", async () => {
  const scopes = [];
  const working = [];
  const { default: DashboardPage } = loadWebModule("../src/app/(app)/dashboard/page.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span", MetricStat: "div", PageHeader: "header", SurfaceCard: "section" },
      "next/link": { default: "a" },
      "@/components/first-run-checklist": { GetStartedCard: "div" },
      "@/lib/setup-status": { getSetupStatus: async () => null },
      "@/lib/api-server": { serverApiFetch: async (path, options) => {
        if (path === "/auth/me") return { currentArtistId: first.artistId, memberships: [first, second] };
        if (path === "/dashboard/stats") return { approvalAttention: {} };
        if (path === "/manager/today/whats-working") {
          working.push(options.artistId);
          // An answer for the wrong band must never be shown.
          return { artistId: second.artistId, pitches: 40 };
        }
        if (path !== "/manager/today") throw new Error("unavailable");
        scopes.push(options.artistId);
        assert.equal(options.cache, "no-store");
        if (options.artistId === second.artistId) throw new Error("unavailable");
        return list(first, true, []);
      } },
      "./coming-up-card": { ComingUpCard: "coming-up" },
      "./today-card": { TodayCard: "today-card" },
      "./networking-leads-card": { NetworkingLeadsCard: "networking-leads" },
      "./whats-working-card": { WhatsWorkingCard: "whats-working" },
      "./who-we-pitched": { WhoWePitched: "div" },
      "./next-show-readiness": { NextShowReadiness: "div", NextShowEmpty: "div" },
      "./bandmate-quick-start": { BandmateQuickStart: "div" }
    }
  });
  const tree = elements(await DashboardPage());
  const card = tree.find(({ type }) => type === "today-card");
  const workingCard = tree.find(({ type }) => type === "whats-working");
  assert.deepEqual(working, [first.artistId], "What's working is read for the active band by id");
  assert.equal(workingCard.props.snapshot, null, "another band's numbers are dropped");
  assert.equal(workingCard.props.loadError, true);
  assert.deepEqual(scopes, [undefined, second.artistId]);
  assert.equal(card.props.today.scope.activeArtistId, first.artistId);
  assert.equal(card.props.today.scope.bands[0].list.artistId, first.artistId);
  assert.equal(card.props.today.scope.bands[1].list, null);
  assert.equal(card.props.loadError, false);
});
