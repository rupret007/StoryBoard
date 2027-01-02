import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { setImmediate } from "node:timers";
import { URL } from "node:url";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements } from "./component-harness.mjs";
import { loadTodayCard as load } from "./today-marks-harness.mjs";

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

test("Home leads with one ranked action and has no repeated status tiles on a quiet day", () => {
  const component = load([], []);
  const primary = (tree) => elements(tree).filter(({ props }) => props.className?.includes("sb-btn-primary"));
  const render = (items) => component.render({ today: today({ items }), loadError: false });
  const empty = render([]);
  assert.match(text(empty), /Nothing needs you right now/);
  assert.equal(primary(empty).length, 0);
  assert.doesNotMatch(text(empty), /Needs tap|Upcoming show|Holds/);
  const separateAlerts = component.render({ today: today({ items: [] }), loadError: false, hasSeparateAlerts: true });
  assert.doesNotMatch(text(separateAlerts), /Nothing needs you/);

  const busy = render(today().items);
  assert.deepEqual(primary(busy).map(text), ["Open reply"]);
  assert.equal(primary(busy)[0].props.href, "/booking-inbox");
  assert.doesNotMatch(text(busy), /Needs your tap|Most important first|Nothing needs you/);
  const preparing = render(today().items.slice(1));
  assert.deepEqual(primary(preparing).map(text), ["Prepare 3 follow-ups"]);
});

test("Home keeps higher priority replies first and shows waiting decisions exactly once", () => {
  const waitingApprovals = { pending: 2, ready: 1, oldestTitle: "Pitch to The Pet Shop" };
  const render = (items) => load([], []).render({ today: today({ items }), loadError: false, waitingApprovals });
  const approval = item({ kind: "approval_decisions", key: "approval_decisions", rank: 2,
    title: "Decide on 2 approvals", href: "/approvals#approval-newer" });
  const tree = render([item(), approval]);
  const links = elements(tree).filter(({ type }) => type === "a");
  assert.deepEqual(links.map(text), ["Open reply", "Review approvals"]);
  assert.deepEqual(links.filter(link => link.props.className.includes("sb-btn-primary")).map(text), ["Open reply"]);
  assert.equal(links[1].props.href, "/approvals#pending-decisions");
  assert.ok(elements(tree).some(({ props }) => props["aria-label"] === "Mark: Decide on 2 approvals"));
  const missing = render([]);
  assert.match(text(missing), /2 requests are waiting for you/);
  assert.match(text(missing), /1 approved request is ready to carry out/);
  assert.doesNotMatch(text(missing), /Nothing needs you|No new booking/);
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
  assert.match(page, /const showDetails = readiness\s*\? <NextShowReadiness model=\{readiness\} showTitle=\{readiness.eventId !== bandWeek\?\.nextShow\?\.id\} \/>\s*: bandWeek && !bandWeek.nextShow \? <NextShowEmpty \/> : null/);
  assert.match(page, /<TodayCard today=\{today\} loadError=\{todayLoadError\} \/>\s*<ComingUpCard week=\{bandWeek\}>\{showDetails\}<\/ComingUpCard>/);
  assert.match(page, /<NetworkingLeadsCard list=\{networkLeads\} loadError=\{networkLoadError\} \/>/);
});

test("a post-show settle prompt is a plain link with no prepare button", () => {
  const tree = load([], []).render({ today: today({ items: [item({ kind: "settle_shows", key: "settle_shows:e1", rank: 1, title: "Wrap up Friday at the Hall",
    detail: "Example Hall. Last night's show. Record the crowd, the door and how it went while it's fresh.", href: "/operations/events/e1", count: undefined })] }), loadError: false });
  assert.match(text(tree), /Wrap up Friday at the Hall/);
  assert.ok(elements(tree).some(({ type, props }) => type === "a" && props?.href === "/operations/events/e1"));
  assert.equal(elements(tree).filter(({ type }) => type === "button").some((button) => /Prepare/.test(text(button))), false);
});

test("Today names the Band profile destination and gives viewers a lineup step they can take", () => {
  for (const [code, verb] of [["no_active_lineup", "add"], ["lineup_all_inactive", "reactivate"]]) {
    const step = item({
      kind: "advance_due", key: `advance_due:gig:${code}`, title: "Harbor Night",
      detail: `Open Band profile and ${verb} each person who plays.`, href: "/band#band-members"
    });
    for (const canPrepare of [true, false]) {
      const tree = load([], []).render({ today: today({ canPrepare, items: [step] }), loadError: false });
      const link = elements(tree).find(({ type }) => type === "a");
      assert.equal(link.props.href, step.href);
      assert.match(text(link), /Open Band profile/);
      if (canPrepare) assert.ok(text(tree).includes(step.detail));
      else {
        assert.ok(text(tree).includes(`Ask an Admin or Manager to ${verb} the people who play in this band.`));
        assert.doesNotMatch(text(tree), /\b(owner|member)\b/i);
        assert.ok(!text(tree).includes(step.detail));
      }
    }
  }
});
