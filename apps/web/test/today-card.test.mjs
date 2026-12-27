import assert from "node:assert/strict";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import * as bandManagerView from "../src/lib/band-manager-view.ts";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import { loadTodayMarks, todayReact } from "./today-marks-harness.mjs";

const item = (patch) => ({
  kind: "venue_replies", key: "venue_replies", rank: 1, title: "Read 2 venue replies",
  detail: "Venues wrote back to a pitch.", href: "/booking-inbox", count: 2, ...patch
});

const today = (patch) => ({
  artistId: "test-band", canPrepare: true, limit: 7, hiddenCount: 0, generatedAt: "2030-03-10T12:00:00.000Z",
  items: [
    item(),
    item({ kind: "follow_ups_due", key: "follow_ups_due", rank: 2, title: "Follow up with 3 venues", href: "/booking-campaigns",
      action: { type: "prepare_follow_ups", label: "Prepare 3 follow-ups" } }),
    item({ kind: "campaign_ready", key: "campaign_ready:c1", rank: 3, title: "Pitch 4 venues: Example run", href: "/booking-campaigns",
      action: { type: "prepare_campaign", campaignId: "c1", label: "Prepare 4 pitches" } })
  ],
  ...patch
});

function load(requests, refreshes, respond = async () => ({ message: "3 follow-ups waiting in Approvals. Nothing was sent." })) {
  let component;
  const doubles = {
    "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(); } },
    "@/components/mobile/UndoToastProvider": { showUndoToast() { return null; } }
  };
  const { TodayCard } = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
    globals: { Date },
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { ArrowRight: "svg", ListChecks: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/band-manager-view": bandManagerView,
      "@/components/mobile/BottomSheet": { BottomSheet: "div" },
      ...doubles,
      "./today-marks": loadTodayMarks(doubles),
      react: todayReact(() => component)
    }
  });
  component = mountComponent(TodayCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");

test("Home writes the same command date on a UTC server and a Perth phone", (t) => {
  const generatedAt = "2026-12-26T22:49:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(generatedAt) });
  const previous = process.env.TZ;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  function renderInZone(zone) {
    process.env.TZ = zone;
    const hidden = [{ key: "overdue_tasks", kind: "overdue_tasks", title: "Clear 1 overdue task",
      state: "snoozed", until: "2026-12-27T22:49:00.000Z" }];
    const tree = load([], []).render({ today: today({ generatedAt, items: [], hidden }), loadError: false });
    const time = elements(tree).find(({ type }) => type === "time");
    const details = elements(tree).find(({ type }) => type === "details");
    return { dateTime: time.props.dateTime, text: text(time), hidden: text(details) };
  }
  const server = renderInZone("UTC");
  assert.equal(server.dateTime, "2026-12-26");
  assert.equal(server.text, "Sat, Dec 26");
  assert.match(server.hidden, /Snoozed until Dec 27/);
  assert.deepEqual(renderInZone("Australia/Perth"), server);
});

test("today lists ranked items with a link each and prepares only approvals", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes);
  const props = { today: today(), loadError: false };
  const tree = component.render(props);
  assert.equal(elements(tree).filter(({ type }) => type === "li").length, 3);
  assert.deepEqual(elements(tree).filter(({ type }) => type === "a").map(({ props: p }) => p.href), ["/booking-inbox", "/booking-campaigns", "/booking-campaigns"]);
  const buttons = elements(tree).filter(({ type }) => type === "button");
  const prepare = buttons.filter((button) => /Prepare/.test(text(button)));
  assert.equal(prepare.length, 2, "only items with a prepare action get a prepare button");
  assert.equal(buttons.filter((button) => text(button) === "Mark").length, 3);
  prepare[0].props.onClick();
  await new Promise(setImmediate);
  prepare[1].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json]))), [
    ["test-band", "/manager/today/prepare", "POST", { type: "prepare_follow_ups" }],
    ["test-band", "/manager/today/prepare", "POST", { type: "prepare_campaign", campaignId: "c1" }]
  ]);
  assert.equal(refreshes.length, 2);
  const status = elements(component.render(props)).find(({ props: p }) => p?.role === "status");
  assert.match(text(status), /Nothing was sent\./);
});

test("viewers see the list without prepare buttons; overflow is counted, not hidden", () => {
  const component = load([], []);
  const tree = component.render({ today: today({ canPrepare: false, hiddenCount: 4 }), loadError: false });
  assert.equal(elements(tree).find(({ type }) => type === "button"), undefined);
  assert.match(text(tree), /4\s+more\s+things are\s+waiting/);
});

test("a held show opens its own booking for review without preparing or sending anything", () => {
  const requests = [];
  const href = "/booking?opportunity=example-hold#opportunity-example-hold";
  const items = [item({ kind: "hold_expiring", key: "hold_expiring:example-hold", href,
    title: "Show on hold: Example Hall", detail: "Record the show once the venue agrees to the date and terms." })];
  for (const canPrepare of [true, false]) {
    const tree = load(requests, []).render({ today: today({ canPrepare, items }), loadError: false });
    const links = elements(tree).filter(({ type }) => type === "a");
    assert.equal(links.length, 1);
    assert.equal(links[0].props.href, href);
    assert.match(text(links[0]), canPrepare ? /Review and confirm show/ : /View held booking/);
    const mark = elements(tree).filter(({ type }) => type === "button");
    assert.equal(mark.length, canPrepare ? 1 : 0);
    if (canPrepare) assert.equal(text(mark[0]), "Mark");
  }
  assert.deepEqual(requests, []);
});

test("a failed load never looks like an empty day", () => {
  const component = load([], []);
  const failed = component.render({ today: null, loadError: true });
  const alert = elements(failed).find(({ props: p }) => p?.role === "alert");
  assert.match(text(alert), /a missing list is not a day off/);
  const empty = component.render({ today: today({ items: [] }), loadError: false });
  assert.match(text(empty), /Nothing needs you right now/);
  assert.equal(elements(empty).find(({ props: p }) => p?.role === "alert"), undefined);
});

test("a failed prepare says nothing was sent", async () => {
  const component = load([], [], async () => { throw new Error("That campaign is no longer waiting to be prepared. Refresh Today."); });
  const props = { today: today(), loadError: false };
  const view = component.render(props);
  elements(view).find((node) => node.type === "button" && /Prepare/.test(text(node))).props.onClick();
  await new Promise(setImmediate);
  const alert = elements(component.render(props)).find(({ props: p }) => p?.role === "alert");
  assert.match(text(alert), /no longer waiting/);
});

test("today copy stays neutral", () => {
  const source = text(load([], []).render({ today: today(), loadError: false }));
  assert.deepEqual(bookingCopyLintViolations(source), []);
});

test("the dashboard checks Today against the open band and shows a load error instead of an empty list", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../src/app/(app)/dashboard/page.tsx", import.meta.url), "utf8");
  assert.match(page, /list.artistId === activeBandId/);
  assert.match(page, /const todayLoadError = !today/);
  assert.match(page, /<TodayCard today=\{today\} loadError=\{todayLoadError\} nextShows=\{nextShows\} \/>\s*\{readiness \? <NextShowReadiness model=\{readiness\} \/> : <NextShowEmpty \/>\}\s*<ComingUpCard week=\{bandWeek\} \/>/);
  assert.match(page, /<NetworkingLeadsCard list=\{networkLeads\} loadError=\{networkLoadError\} \/>/);
});

test("a post-show settle prompt is a plain link with no prepare button", () => {
  const tree = load([], []).render({ today: today({ items: [item({ kind: "settle_shows", key: "settle_shows:e1", rank: 1, title: "Wrap up Friday at the Hall",
    detail: "Example Hall. Last night's show. Record the crowd, the door and how it went while it's fresh.", href: "/operations/events/e1", count: undefined })] }), loadError: false });
  assert.match(text(tree), /Wrap up Friday at the Hall/);
  assert.ok(elements(tree).some(({ type, props }) => type === "a" && props?.href === "/operations/events/e1"));
  assert.equal(elements(tree).filter(({ type }) => type === "button").some((button) => /Prepare/.test(text(button))), false);
});

test("Today names Band profile for lineup links and keeps Open show for show details", () => {
  const items = [
    item({ kind: "advance_due", key: "advance_due:gig:no_active_lineup", href: "/band#band-members", title: "No people recorded" }),
    item({ kind: "advance_due", key: "advance_due:other:start_missing", href: "/operations?tab=events&event=other", title: "Start missing", rank: 2 })
  ];
  const tree = load([], []).render({ today: today({ items }), loadError: false });
  const links = elements(tree).filter(({ type }) => type === "a");
  assert.deepEqual(links.map(text), ["Open Band profile", "Open show"]);
});

test("Today directs viewers to someone who can update the lineup on Band profile", () => {
  for (const [code, action] of [["no_active_lineup", "add"], ["lineup_all_inactive", "reactivate"]]) {
    const items = [item({
      kind: "advance_due", key: `advance_due:gig:${code}`, href: "/band#band-members",
      title: action === "add" ? "No people recorded" : "Everyone is inactive",
      detail: action === "add" ? "Open Band profile and add each person who plays." : "Open Band profile and tap Reactivate for each person who plays."
    })];
    const tree = load([], []).render({ today: today({ canPrepare: false, items }), loadError: false });
    assert.match(text(tree), new RegExp(`Ask an owner or member to ${action}`));
    assert.doesNotMatch(text(tree), /Open Band profile and|tap Reactivate/);
    assert.ok(elements(tree).some((node) => node.type === "a" && node.props.href === "/band#band-members"));
  }
});
