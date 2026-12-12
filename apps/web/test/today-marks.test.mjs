import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as bandManagerView from "../src/lib/band-manager-view.ts";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import { loadTodayMarks, memoryStorage, todayReact } from "./today-marks-harness.mjs";

const STORAGE_KEY = "storyboard:today-marks:v1";
const HOUR = 60 * 60_000;
const flush = () => new Promise(setImmediate);
const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.json ?? null])));
const stored = (storage) => JSON.parse(storage.getItem(STORAGE_KEY) ?? "[]");

const item = (patch) => ({ kind: "overdue_tasks", key: "overdue_tasks", rank: 1, title: "Clear 1 overdue task", detail: "x", href: "/tasks", ...patch });
const list = (artistId, patch) => ({
  artistId, canPrepare: true, limit: 7, hiddenCount: 0, generatedAt: "2030-03-10T12:00:00.000Z",
  items: [item(), item({ kind: "venue_replies", key: "venue_replies", rank: 2, title: "Read 1 venue reply", href: "/booking-inbox" })],
  hidden: [],
  ...patch
});
const mark = (patch) => ({ operatorId: "op-1", artistId: "band-a", key: "overdue_tasks", title: "Clear 1 overdue task", choice: "snooze1", ...patch });
const listed = (...entries) => new Map(entries);

function loadStore({ storage = memoryStorage(), respond = async () => ({}) } = {}) {
  const requests = [];
  const toasts = [];
  const marks = loadTodayMarks({
    "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
    "@/components/mobile/UndoToastProvider": { showUndoToast(options) { toasts.push(options); return toasts.length; } }
  }, { sessionStorage: storage });
  return { marks, requests, toasts, storage };
}

test("a mark waits out its Undo window before saving, and Undo drops it without a request", async () => {
  const { marks, requests, toasts, storage } = loadStore();
  marks.markTodayItem(mark());
  assert.deepEqual(Object.keys(marks.todayMarksSnapshot().pending), ["band-a:overdue_tasks"]);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].message, "Snoozed for a day.");
  assert.equal(toasts[0].description, "Undo within 5 seconds to keep it on Today.");
  assert.equal(stored(storage).length, 1);
  marks.markTodayItem(mark());
  assert.equal(toasts.length, 1, "marking the same item twice does not stack a second Undo");

  toasts[0].onUndo();
  await flush();
  assert.deepEqual(Object.keys(marks.todayMarksSnapshot().pending), []);
  assert.equal(marks.todayMarksSnapshot().notice, null);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.deepEqual(requests, []);
});

test("a mark being saved is not kept for a reload, so a reload cannot save it twice", async () => {
  let finish;
  const saved = list("band-a", { generatedAt: "2030-03-10T12:05:00.000Z", items: [] });
  const { marks, requests, toasts, storage } = loadStore({ respond: () => new Promise((resolve) => { finish = () => resolve(saved); }) });
  marks.markTodayItem(mark({ choice: "never" }));
  toasts[0].onCommit();
  assert.deepEqual(sent(requests), [["band-a", "/manager/today/feedback", { key: "overdue_tasks", action: "never" }]]);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.equal(marks.todayMarksSnapshot().pending["band-a:overdue_tasks"].saving, true);
  toasts[0].onCommit();
  assert.equal(requests.length, 1);
  finish();
  await flush();
  assert.deepEqual(Object.keys(marks.todayMarksSnapshot().pending), []);
  assert.equal(marks.todayMarksSnapshot().lists["band-a"].generatedAt, "2030-03-10T12:05:00.000Z");
});

test("closing Today drops a finished mark's notice but keeps one still inside its Undo window", async () => {
  const { marks, toasts } = loadStore({ respond: async () => list("band-a", { generatedAt: "2030-03-10T12:05:00.000Z" }) });
  marks.markTodayItem(mark());
  marks.clearSettledTodayNotice();
  assert.equal(marks.todayMarksSnapshot().notice.text, "Snoozed for a day.");
  toasts[0].onCommit();
  await flush();
  assert.equal(marks.todayMarksSnapshot().notice.text, "Snoozed for a day.");
  marks.clearSettledTodayNotice();
  assert.equal(marks.todayMarksSnapshot().notice, null);
});

test("a refused save brings the item back and says why", async () => {
  const { marks, toasts } = loadStore({ respond: async () => { throw { message: "Failed sends and replies always show on Today. Snooze it instead." }; } });
  marks.markTodayItem(mark({ choice: "never", key: "venue_replies", title: "Read 1 venue reply" }));
  toasts[0].onCommit();
  await flush();
  const snapshot = marks.todayMarksSnapshot();
  assert.deepEqual(Object.keys(snapshot.pending), []);
  assert.equal(snapshot.notice.tone, "error");
  assert.equal(snapshot.notice.text, "Choose Snooze to hide a reply or failed send for a few days.");
});

test("marks with no signed-in person stay in the page and never reach storage", () => {
  const storage = memoryStorage();
  const writes = [];
  const setItem = storage.setItem;
  storage.setItem = (key, value) => { writes.push(key); setItem(key, value); };
  const { marks, toasts } = loadStore({ storage });
  marks.markTodayItem(mark({ operatorId: null }));
  assert.equal(toasts.length, 1);
  assert.deepEqual(writes, []);
  marks.adoptStoredTodayMarks({ operatorId: null, listed: listed(["band-a:overdue_tasks", "Clear 1 overdue task"]), loadedBands: new Set(["band-a"]) });
  assert.equal(toasts.length, 1);
});

test("after a reload only the same person's recent mark on the same item comes back; others are dropped unsaved", () => {
  const now = Date.parse("2030-03-10T12:30:00.000Z");
  const storage = memoryStorage({ [STORAGE_KEY]: JSON.stringify([
    { ...mark(), markedAt: now - 60_000 },
    { ...mark({ operatorId: "op-2", key: "venue_replies", title: "Read 1 venue reply" }), markedAt: now - 60_000 },
    { ...mark({ key: "campaign_ready:c1", title: "Pitch 4 venues: Example run" }), markedAt: now - 60_000 },
    { ...mark({ key: "hold_expiring:h1", title: "Show on hold: Example Hall" }), markedAt: now - HOUR - 1 },
    { ...mark({ key: "follow_ups_due", title: "Follow up", choice: "send" }), markedAt: now - 60_000 },
    { ...mark({ artistId: "band-b", key: "stalled_conversations", title: "Nudge or close 1 quiet booking" }), markedAt: now - 60_000 },
    "not a mark"
  ]) });
  const { marks, requests, toasts } = loadStore({ storage });
  marks.adoptStoredTodayMarks({
    operatorId: "op-1",
    listed: listed(
      ["band-a:overdue_tasks", "Clear 1 overdue task"],
      ["band-a:venue_replies", "Read 1 venue reply"],
      ["band-a:campaign_ready:c1", "Pitch 6 venues: Example run"],
      ["band-a:hold_expiring:h1", "Show on hold: Example Hall"],
      ["band-a:follow_ups_due", "Follow up"]
    ),
    loadedBands: new Set(["band-a"])
  }, now);

  assert.deepEqual(Object.keys(marks.todayMarksSnapshot().pending), ["band-a:overdue_tasks"]);
  assert.deepEqual(toasts.map(({ message }) => message), ["Snoozed for a day."], "the restored mark gets a fresh Undo window");
  assert.deepEqual(requests, [], "nothing is saved without its Undo window");
  assert.deepEqual(stored(storage).map(({ artistId, key }) => `${artistId}:${key}`), ["band-a:overdue_tasks", "band-b:stalled_conversations"],
    "a band that has not loaded keeps its mark");

  toasts[0].onUndo();
  marks.adoptStoredTodayMarks({
    operatorId: "op-1",
    listed: listed(["band-b:stalled_conversations", "Nudge or close 1 quiet booking"]),
    loadedBands: new Set(["band-a", "band-b"])
  }, now);
  assert.deepEqual(Object.keys(marks.todayMarksSnapshot().pending), ["band-b:stalled_conversations"]);
  assert.equal(toasts.length, 2);
});

test("unreadable storage is ignored instead of breaking Today", () => {
  for (const raw of ["{", "{\"a\":1}", "null"]) {
    const { marks, toasts } = loadStore({ storage: memoryStorage({ [STORAGE_KEY]: raw }) });
    marks.adoptStoredTodayMarks({ operatorId: "op-1", listed: listed(["band-a:overdue_tasks", "Clear 1 overdue task"]), loadedBands: new Set(["band-a"]) });
    assert.equal(toasts.length, 0);
  }
  const blocked = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("QuotaExceededError"); }, removeItem() {} };
  const { marks, toasts } = loadStore({ storage: blocked });
  marks.markTodayItem(mark());
  assert.equal(toasts.length, 1, "a mark still works when storage is blocked");
});

function loadCard({ storage, respond = async () => ({}) }) {
  let component;
  const requests = [];
  const toasts = [];
  const effects = [];
  const ran = [];
  const doubles = {
    "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
    "@/components/mobile/UndoToastProvider": { showUndoToast(options) { toasts.push(options); return toasts.length; } }
  };
  const { TodayCard } = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { ArrowRight: "svg", ListChecks: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/band-manager-view": bandManagerView,
      "@/components/mobile/BottomSheet": { BottomSheet: "div" },
      ...doubles,
      "./today-marks": loadTodayMarks(doubles, { sessionStorage: storage }),
      react: todayReact(() => component, effects)
    }
  });
  component = mountComponent(TodayCard);
  return {
    requests,
    toasts,
    render(props) {
      effects.length = 0;
      const tree = component.render(props);
      effects.forEach(({ effect, deps }, index) => {
        const before = ran[index];
        if (before && deps.length === before.length && deps.every((dep, at) => Object.is(dep, before[at]))) return;
        ran[index] = deps;
        effect();
      });
      return tree;
    }
  };
}

const scoped = (today, operatorId) => ({
  ...today,
  scope: { activeArtistId: today.artistId, bands: [{ artistId: today.artistId, artistName: "Example Band", list: today }], contextUnavailable: false, operatorId }
});
const markRows = (tree) => elements(tree).filter(({ type }) => type === "li").filter((li) => text(li).includes("Mark…")).map(text);

test("reloading Today inside the Undo window keeps the item hidden and offers Undo again instead of dropping the mark", async () => {
  const storage = memoryStorage();
  const props = { today: scoped(list("band-a"), "op-1"), loadError: false };
  const before = loadCard({ storage });
  const select = elements(before.render(props)).find(({ type }) => type === "select");
  select.props.onChange({ target: { value: "snooze3" } });
  assert.equal(before.toasts.length, 1);
  assert.deepEqual(before.requests, []);

  const saved = list("band-a", { generatedAt: "2030-03-10T12:05:00.000Z", items: [item({ kind: "venue_replies", key: "venue_replies", title: "Read 1 venue reply" })],
    hidden: [{ key: "overdue_tasks", kind: "overdue_tasks", title: "Clear 1 overdue task", state: "snoozed", until: "2030-03-13T12:05:00.000Z" }] });
  const after = loadCard({ storage, respond: async () => saved });
  after.render(props);
  assert.deepEqual(after.toasts.map(({ message }) => message), ["Snoozed for 3 days."]);
  let tree = after.render(props);
  assert.equal(markRows(tree).some((row) => row.includes("Clear 1 overdue task")), false);
  assert.match(text(tree), /Snoozed for 3 days\./);
  assert.deepEqual(after.requests, []);

  after.toasts[0].onCommit();
  await flush();
  assert.deepEqual(sent(after.requests), [["band-a", "/manager/today/feedback", { key: "overdue_tasks", action: "snooze", days: 3 }]]);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  tree = after.render(props);
  assert.match(text(tree), /Hidden by you \(\s*1\s*\)/);
});

test("signing out clears stored titles and operator ids so the next page cannot restore them", () => {
  const storage = memoryStorage();
  const first = loadStore({ storage });
  first.marks.markTodayItem(mark({ title: "Private gig at Example Hall", operatorId: "op-1" }));
  assert.equal(stored(storage)[0].title, "Private gig at Example Hall");
  assert.equal(stored(storage)[0].operatorId, "op-1");
  first.marks.clearStoredTodayMarks();
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.deepEqual(Object.keys(first.marks.todayMarksSnapshot().pending), []);
  assert.equal(first.marks.todayMarksSnapshot().notice, null);

  const second = loadStore({ storage });
  second.marks.adoptStoredTodayMarks({
    operatorId: "op-1",
    listed: listed(["band-a:overdue_tasks", "Private gig at Example Hall"]),
    loadedBands: new Set(["band-a"])
  });
  assert.deepEqual(second.toasts, []);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test("sign-out clears Today marks only after logout succeeds", () => {
  const session = readFileSync(new URL("../src/components/operator-session.tsx", import.meta.url), "utf8");
  const invite = readFileSync(new URL("../src/app/(standalone)/onboarding/invite-client.tsx", import.meta.url), "utf8");
  for (const source of [session, invite]) {
    const logout = source.indexOf('"/auth/logout"');
    const clear = source.indexOf("clearStoredTodayMarks()");
    assert.ok(logout > -1 && clear > logout, source.slice(0, 80));
  }
});

test("a different person signing in on the same tab never inherits a mark", () => {
  const storage = memoryStorage();
  const before = loadCard({ storage });
  const select = elements(before.render({ today: scoped(list("band-a"), "op-1"), loadError: false })).find(({ type }) => type === "select");
  select.props.onChange({ target: { value: "done" } });
  const other = loadCard({ storage });
  const tree = other.render({ today: scoped(list("band-a"), "op-2"), loadError: false });
  assert.deepEqual(other.toasts, []);
  assert.equal(markRows(tree).some((row) => row.includes("Clear 1 overdue task")), true);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});
