import assert from "node:assert/strict";
import test from "node:test";
import { TODAY_NEVER_BLOCKED_KINDS } from "@storyboard/shared";
import * as bandManagerView from "../src/lib/band-manager-view.ts";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import { loadTodayMarks, todayReact } from "./today-marks-harness.mjs";

const item = (patch) => ({ kind: "overdue_tasks", key: "overdue_tasks", rank: 1, title: "Clear 1 overdue task", detail: "x", href: "/tasks", ...patch });
const today = (patch) => ({
  artistId: "test-band", canPrepare: true, limit: 7, hiddenCount: 0, generatedAt: "2030-03-10T12:00:00.000Z",
  items: [item(), item({ kind: "venue_replies", key: "venue_replies", rank: 2, title: "Read 1 venue reply", href: "/booking-inbox" })],
  hidden: [],
  ...patch
});

function load(requests, respond, toasts = []) {
  let component;
  const refreshes = [];
  const doubles = {
    "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
    "@/components/mobile/UndoToastProvider": { showUndoToast(options) { toasts.push(options); return 1; } }
  };
  const loaded = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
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
  component = mountComponent(loaded.TodayCard);
  return { component, refreshes, module: loaded, remount: () => { component = mountComponent(loaded.TodayCard); return component; } };
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.json ?? null])));
const selects = (tree) => elements(tree).filter(({ type }) => type === "select");
const options = (select) => elements(select).filter(({ type }) => type === "option").map(({ props }) => props.value);
const flush = () => new Promise(setImmediate);

test("the card's never-suggest block list matches shared", () => {
  const { module } = load([], async () => ({}));
  assert.deepEqual(JSON.parse(JSON.stringify(module.TODAY_NEVER_BLOCKED)), [...TODAY_NEVER_BLOCKED_KINDS]);
});

test("members can mark items; replies can be snoozed but never muted; viewers get no controls", () => {
  const { component } = load([], async () => ({}));
  const tree = component.render({ today: today(), loadError: false });
  const [chore, reply] = selects(tree);
  assert.deepEqual(options(chore), ["", "done", "snooze1", "snooze3", "never"]);
  assert.deepEqual(options(reply), ["", "done", "snooze1", "snooze3"]);
  const marks = elements(tree).filter((node) => node.type === "button" && node.props.children === "Mark");
  assert.equal(marks.length, 2);
  marks[1].props.onClick();
  const sheet = component.render({ today: today(), loadError: false });
  const labels = elements(sheet).filter((node) => node.type === "button").map((node) => node.props.children);
  assert.ok(labels.includes("Snooze 1 day"));
  assert.equal(labels.includes("Never suggest"), false);
  assert.equal(selects(component.render({ today: today({ canPrepare: false }), loadError: false })).length, 0);
});

test("marking an item posts feedback, shows the new list, and a late stale refresh cannot bring it back", async () => {
  const requests = [];
  const toasts = [];
  const after = today({ generatedAt: "2030-03-10T12:05:00.000Z", items: [item({ kind: "venue_replies", key: "venue_replies", title: "Read 1 venue reply" })],
    hidden: [{ key: "overdue_tasks", kind: "overdue_tasks", title: "Clear 1 overdue task", state: "snoozed", until: "2030-03-13T12:05:00.000Z" }] });
  const { component, refreshes } = load(requests, async () => after, toasts);
  const props = { today: today(), loadError: false };
  selects(component.render(props))[0].props.onChange({ target: { value: "snooze3" } });
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].description, "Undo within 5 seconds to keep it on Today.");
  assert.deepEqual(sent(requests), []);
  toasts[0].onUndo();
  assert.deepEqual(sent(requests), []);
  selects(component.render(props))[0].props.onChange({ target: { value: "snooze3" } });
  toasts.at(-1).onCommit();
  await flush();
  assert.deepEqual(sent(requests), [["test-band", "/manager/today/feedback", { key: "overdue_tasks", action: "snooze", days: 3 }]]);
  assert.equal(refreshes.length, 0);
  let tree = component.render(props);
  assert.match(text(tree), /Snoozed for 3 days\./);
  assert.match(text(tree), /Hidden by you \(\s*1\s*\)/);
  assert.equal(text(tree).includes("Open Approvals"), false);
  tree = component.render({ today: today(), loadError: false });
  assert.equal(elements(tree).filter(({ type }) => type === "li").filter((li) => text(li).includes("Mark…")).length, 1, "the older server list does not win");
});

test("a mark made before leaving Today stays hidden on a card mounted later, which then shows the saved list", async () => {
  const requests = [];
  const toasts = [];
  const after = today({ generatedAt: "2030-03-10T12:05:00.000Z", items: [item({ kind: "venue_replies", key: "venue_replies", title: "Read 1 venue reply" })],
    hidden: [{ key: "overdue_tasks", kind: "overdue_tasks", title: "Clear 1 overdue task", state: "done", until: null }] });
  const { component, remount } = load(requests, async () => after, toasts);
  const props = { today: today(), loadError: false };
  const rows = (tree) => elements(tree).filter(({ type }) => type === "li").filter((li) => text(li).includes("Mark…")).map(text);
  selects(component.render(props))[0].props.onChange({ target: { value: "done" } });

  const later = remount();
  let tree = later.render(props);
  assert.equal(rows(tree).some((row) => row.includes("Clear 1 overdue task")), false, "the item stays hidden during its Undo window");
  assert.match(text(tree), /Marked done\./);
  assert.deepEqual(sent(requests), []);

  toasts[0].onCommit();
  await flush();
  assert.deepEqual(sent(requests), [["test-band", "/manager/today/feedback", { key: "overdue_tasks", action: "done" }]]);
  tree = later.render(props);
  assert.deepEqual(rows(tree).map((row) => row.includes("Read 1 venue reply")), [true]);
  assert.match(text(tree), /Hidden by you \(\s*1\s*\)/);
});

test("undo brings an item back; a refused mark shows why", async () => {
  const requests = [];
  const toasts = [];
  const hiddenList = today({ items: [], hidden: [{ key: "stalled_conversations", kind: "stalled_conversations", title: "Nudge or close 1 quiet booking", state: "never", until: null }] });
  const { component } = load(requests, async (path) => {
    if (path.endsWith("/undo")) return today({ generatedAt: "2030-03-10T12:10:00.000Z" });
    throw { message: "That item is no longer on Today. Refresh Today." };
  }, toasts);
  let tree = component.render({ today: hiddenList, loadError: false });
  assert.match(text(tree), /Never suggested/);
  elements(tree).find(({ type, props }) => type === "button" && props.children === "Undo").props.onClick();
  await flush();
  assert.deepEqual(sent(requests), [["test-band", "/manager/today/feedback/undo", { key: "stalled_conversations" }]]);
  tree = component.render({ today: hiddenList, loadError: false });
  assert.match(text(tree), /Back on Today\./);
  selects(tree)[0].props.onChange({ target: { value: "done" } });
  toasts.at(-1).onCommit();
  await flush();
  assert.match(text(component.render({ today: hiddenList, loadError: false })), /no longer on Today/);
});

test("the digest page only reads, and says it stays in the app", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../src/app/(app)/digest/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<DailyDigest>\("\/manager\/today\/digest", \{ cache: "no-store" \}\)/);
  assert.equal(/method:|scopedApiFetch|sendMessage|mailto:/.test(page), false);
  assert.match(page, /nothing is emailed/);
  assert.match(page, /a missing digest is not a quiet day/);
  const dashboard = readFileSync(new URL("../src/app/(app)/dashboard/page.tsx", import.meta.url), "utf8");
  assert.match(dashboard, /<Link href="\/digest"/);
});
