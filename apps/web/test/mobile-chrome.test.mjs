import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readSource = (file) => readFileSync(join(root, "src", file), "utf8");
const items = loadWebModule("../src/components/mobile/command-palette-items.ts");

function text(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  const children = node.props?.children;
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map((child) => text(child)).join("");
  return text(children);
}

function walk(tree) {
  return elements(tree);
}

function byType(tree, type) {
  return walk(tree).filter((node) => node.type === type);
}

function buttons(tree, label) {
  return walk(tree).filter((node) => node.type === "button" && text(node) === label);
}

test("palette shortcuts, scoring, and live jump targets stay drafts-only navigation", () => {
  assert.equal(items.isPaletteShortcut({ key: "k", ctrlKey: true, metaKey: false, altKey: false }), true);
  assert.equal(items.isPaletteShortcut({ key: "K", ctrlKey: false, metaKey: true, altKey: false }), true);
  assert.equal(items.isPaletteShortcut({ key: "k", ctrlKey: false, metaKey: false, altKey: false }), false);
  assert.equal(items.isPaletteShortcut({ key: "k", ctrlKey: true, metaKey: false, altKey: true }), false);
  assert.equal(items.isPaletteShortcut({ key: "k", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }), false);
  assert.equal(items.isPaletteShortcut({ key: "k", ctrlKey: true, metaKey: false, altKey: false, repeat: true }), false);

  assert.equal(items.scorePaletteEntry("page-today", "today", ["Today", "dashboard", "home"]), 1);
  assert.equal(items.scorePaletteEntry("page-today", "  VENUE ", ["Today"]), 0);
  assert.equal(items.scorePaletteEntry("venue-hall", "", ["Example Hall"]), 1);
  assert.equal(items.findPaletteItem([{ id: "venue-Hall", label: "Hall", keywords: [], href: "/venues", action: "navigate", group: "Venues" }], "VENUE-HALL")?.href, "/venues");

  const venues = Array.from({ length: 41 }, (_, index) => ({ id: `v${index}`, name: `Room ${String(index).padStart(2, "0")}`, city: "Austin" }));
  const built = items.buildPaletteItems({
    showTeamLink: false,
    currentArtistId: "rad",
    bands: [{ artistId: "rad", artistName: "Rad Dad" }, { artistId: "stale", artistName: " Stalemate " }, { artistId: " ", artistName: "Skip" }],
    venues: [...venues, { id: " ", name: "Missing" }, { id: "ok", name: "  " }],
    shows: [
      { id: "gig-1", title: "Saturday Set", type: "gig", venueName: "Example Hall" },
      { id: "reh-1", title: "Practice", type: "rehearsal" },
      { id: "blank", title: " ", type: "gig" }
    ]
  });
  for (const label of ["Home", "Approvals", "Shows", "Venues", "Bands", "Settings", "Approval preview"]) {
    assert.ok(built.some((item) => item.label === label), label);
  }
  assert.equal(built.some((item) => item.label === "Team"), false);
  assert.equal(built.find((item) => item.id === "page-today").href, "/dashboard");
  assert.equal(built.find((item) => item.id === "page-inbox").href, "/approvals");
  assert.equal(built.find((item) => item.id === "page-shows").href, "/operations");
  assert.equal(built.find((item) => item.id === "page-settings").href, "/settings");
  assert.equal(built.find((item) => item.id === "page-settings").hint, "Notifications");
  assert.equal(built.find((item) => item.id === "page-approval-preview").action, "preview");
  assert.equal(built.find((item) => item.id === "band-rad").action, "navigate");
  assert.equal(built.find((item) => item.id === "band-stale").action, "switch-band");
  assert.equal(built.some((item) => item.label === "Practice"), false);
  assert.equal(built.find((item) => item.id === "show-gig-1").href, "/operations/events/gig-1");
  assert.equal(built.find((item) => item.id === "show-gig-1").hint, "Example Hall");
  assert.equal(built.find((item) => item.id === "venue-v0").href, "/venues?venue=v0");
  assert.equal(built.filter((item) => item.group === "Venues").length, items.PALETTE_RECORD_LIMIT);
  assert.equal(built.filter((item) => item.group === "Shows").length, 1);

  const withTeam = items.buildPaletteItems({ showTeamLink: true, currentArtistId: null, bands: [], venues: [], shows: [] });
  assert.ok(withTeam.some((item) => item.href === "/team"));
});

test("bottom sheet exposes a 44px close control, drag handle, and desktop dialog", () => {
  let component;
  const react = {
    useState: (initial) => component.useState(initial),
    useEffect: () => {},
    useId: (() => { let n = 0; return () => "sheet-" + ++n; })(),
    useRef: (current) => ({ current })
  };
  const { BottomSheet } = loadWebModule("../src/components/mobile/BottomSheet.tsx", {
    imports: {
      react,
      "lucide-react": { X: () => null },
      vaul: {
        Drawer: {
          Root: "root",
          Portal: "portal",
          Overlay: "overlay",
          Content: "content",
          Handle: "handle",
          Title: "h2",
          Description: "p"
        }
      }
    }
  });
  component = mountComponent(BottomSheet);
  const closed = component.render({
    open: false,
    onOpenChange() {},
    title: "Approval preview",
    description: "Nothing is sent.",
    children: "Body",
    presentation: "phone"
  });
  assert.equal(closed, null);

  const closes = [];
  const phone = component.render({
    open: true,
    onOpenChange(next) { closes.push(next); },
    title: "Approval preview",
    description: "Nothing is sent and no decision is recorded.",
    children: "Draft body",
    presentation: "phone"
  });
  const content = walk(phone).find((node) => node.props?.["data-testid"] === "bottom-sheet");
  assert.equal(content.props["data-presentation"], "phone");
  assert.match(content.props.className, /pb-\[max\(1rem,env\(safe-area-inset-bottom\)\)\]/);
  assert.match(content.props.className, /inset-x-0 bottom-0/);
  const handle = walk(phone).find((node) => node.props?.["data-testid"] === "bottom-sheet-handle");
  assert.equal(handle.props["aria-hidden"], true);
  assert.match(handle.props.className, /h-1\.5 w-12/);
  assert.match(walk(phone).map(text).join(" "), /Approval preview/);
  assert.match(walk(phone).map(text).join(" "), /Nothing is sent and no decision is recorded/);
  assert.match(walk(phone).map(text).join(" "), /Draft body/);
  const close = walk(phone).find((node) => node.type === "button" && node.props["aria-label"] === "Close");
  assert.match(close.props.className, /min-h-11 min-w-11/);
  assert.match(close.props.className, /h-11 w-11/);
  close.props.onClick();
  assert.deepEqual(closes, [false]);

  const desktop = component.render({
    open: true,
    onOpenChange() {},
    title: "Approval preview",
    description: "Centered on a wide screen.",
    children: "Desktop body",
    presentation: "desktop"
  });
  assert.equal(desktop.type, "dialog");
  assert.equal(desktop.props["data-presentation"], "desktop");
  assert.match(desktop.props.className, /w-\[min\(32rem,calc\(100vw-1\.5rem\)\)\]/);
  assert.equal(walk(desktop).some((node) => node.props?.["data-testid"] === "bottom-sheet-handle"), false);
  const desktopClose = walk(desktop).find((node) => node.type === "button" && node.props["aria-label"] === "Close");
  assert.match(desktopClose.props.className, /min-h-11 min-w-11/);
  assert.match(walk(desktop).map(text).join(" "), /Centered on a wide screen/);
});

function sonnerDouble(id) {
  const toasts = [];
  const closed = [];
  const toast = (message, options) => {
    toasts.push({ message, options });
    return typeof id === "function" ? id(toasts.length) : id;
  };
  toast.dismiss = (toastId) => { closed.push(toastId ?? "all"); };
  return { toasts, closed, sonner: { toast, Toaster: "toaster" } };
}

function undoClock() {
  const timers = [];
  let now = 0;
  return {
    timers,
    advance(ms) { now += ms; },
    live: () => timers.filter((timer) => !timer.cleared),
    setTimeout(fn, ms) {
      timers.push({ fn, ms, cleared: false });
      return timers.length;
    },
    clearTimeout(id) {
      timers[id - 1].cleared = true;
    },
    now: () => now
  };
}

test("showUndoToast commits after 5 seconds and Undo cancels that commit", () => {
  const { toasts, closed, sonner } = sonnerDouble("toast-1");
  const { showUndoToast, UndoToastProvider, UNDO_TOAST_MS } = loadWebModule("../src/components/mobile/UndoToastProvider.tsx", {
    imports: { sonner }
  });
  assert.equal(UNDO_TOAST_MS, 5000);
  const provider = UndoToastProvider({ children: "app" });
  const toaster = walk(provider).find((node) => node.type === "toaster");
  assert.equal(toaster.props.theme, "dark");
  assert.equal(toaster.props.position, "bottom-center");
  assert.equal(toaster.props.duration, 5000);
  assert.equal(toaster.props.toastOptions.actionButtonStyle.minHeight, 44);
  assert.equal(toaster.props.toastOptions.actionButtonStyle.minWidth, 44);

  const pending = [];
  const clock = {
    setTimeout(fn, ms) {
      pending.push({ fn, ms, cleared: false });
      return pending.length;
    },
    clearTimeout(id) {
      pending[id - 1].cleared = true;
    }
  };
  let undos = 0;
  let commits = 0;
  const id = showUndoToast({
    message: "Deferred: Draft reply",
    description: "Nothing is sent and no decision is recorded.",
    onUndo() { undos += 1; },
    onCommit() { commits += 1; }
  }, clock);
  assert.equal(id, "toast-1");
  assert.equal(toasts[0].message, "Deferred: Draft reply");
  assert.equal(toasts[0].options.duration, 5000);
  assert.equal(toasts[0].options.description, "Nothing is sent and no decision is recorded.");
  assert.equal(toasts[0].options.action.label, "Undo");
  assert.equal(toasts[0].options.actionButtonStyle.minHeight, 44);
  assert.equal(toasts[0].options.actionButtonStyle.minWidth, 44);
  assert.equal(pending[0].ms, 5000);

  toasts[0].options.action.onClick();
  toasts[0].options.onDismiss();
  pending[0].fn();
  assert.equal(undos, 1);
  assert.equal(commits, 0);
  assert.equal(pending[0].cleared, true);

  let secondCommits = 0;
  showUndoToast({ message: "Archived: Draft reply", onUndo() {}, onCommit() { secondCommits += 1; } }, clock);
  const swipe = toasts[1];
  swipe.options.onDismiss();
  pending[1].fn();
  assert.equal(secondCommits, 1);

  let thirdCommits = 0;
  showUndoToast({ message: "Still pending", onUndo() {}, onCommit() { thirdCommits += 1; } }, clock);
  assert.deepEqual(closed, []);
  pending[2].fn();
  assert.deepEqual(closed, ["toast-1"], "a committed change takes its Undo button off screen");
  toasts[2].options.onDismiss();
  toasts[2].options.onAutoClose();
  toasts[2].options.action.onClick();
  assert.equal(thirdCommits, 1);
});

test("stage mode hides open Undo toasts without committing them and brings them back with a full window", () => {
  const dismissed = [];
  const { toasts, closed, sonner } = sonnerDouble("toast-stage");
  const { showUndoToast, syncStageToastSuppression, UNDO_TOAST_MS } = loadWebModule("../src/components/mobile/UndoToastProvider.tsx", {
    imports: { sonner, react: { useEffect() {} } }
  });
  const stage = { querySelector: (selector) => selector === "[data-stage-view]" ? { stage: true } : null };
  const plain = { querySelector: () => null };
  const clock = undoClock();
  let commits = 0;
  let undos = 0;
  assert.equal(syncStageToastSuppression(plain, () => dismissed.push("dismiss")), false);
  const shown = showUndoToast({ message: "Snoozed", onUndo() { undos += 1; }, onCommit() { commits += 1; } }, clock);
  assert.equal(shown, "toast-stage");
  clock.advance(4000);

  assert.equal(syncStageToastSuppression(stage, () => dismissed.push("dismiss")), true);
  assert.deepEqual(dismissed, ["dismiss"]);
  assert.deepEqual(closed, ["toast-stage"]);
  assert.equal(clock.live().length, 0, "the Undo window stops while Stage Mode is on screen");
  toasts[0].options.onDismiss();
  toasts[0].options.onAutoClose();
  assert.equal(commits, 0, "hiding the toast for Stage Mode must not save the change");
  assert.equal(syncStageToastSuppression(stage, () => dismissed.push("again")), true);
  assert.deepEqual(dismissed, ["dismiss"]);

  assert.equal(showUndoToast({ message: "Hidden", onUndo() {}, onCommit() { commits += 1; } }, clock), null);
  assert.equal(toasts.length, 1);
  assert.equal(commits, 0);

  assert.equal(syncStageToastSuppression(plain, () => dismissed.push("again")), false);
  assert.deepEqual(dismissed, ["dismiss"]);
  assert.deepEqual(toasts.map(({ message }) => message), ["Snoozed", "Snoozed", "Hidden"]);
  assert.deepEqual(clock.live().map(({ ms }) => ms), [UNDO_TOAST_MS, UNDO_TOAST_MS], "each held change gets a full Undo window back");
  toasts[1].options.action.onClick();
  assert.equal(undos, 1);
  clock.live()[0].fn();
  assert.equal(commits, 1);
  assert.equal(clock.live().length, 0);
  assert.equal(showUndoToast({ message: "Back", onUndo() {}, onCommit() {} }, clock), "toast-stage");
});

test("a change can be undone from outside its toast, once, and the toast goes away", () => {
  const { toasts, closed, sonner } = sonnerDouble((count) => `toast-${count}`);
  const { showUndoToast, undoPendingChange } = loadWebModule("../src/components/mobile/UndoToastProvider.tsx", {
    imports: { sonner }
  });
  const clock = undoClock();
  let undos = 0;
  let commits = 0;
  const change = { message: "Archived: Draft reply", onUndo() { undos += 1; }, onCommit() { commits += 1; } };
  const other = { message: "Deferred: Other draft", onUndo() { undos += 10; }, onCommit() { commits += 10; } };
  showUndoToast(change, clock);
  showUndoToast(other, clock);
  undoPendingChange(change);
  assert.equal(undos, 1);
  assert.deepEqual(closed, ["toast-1"]);
  undoPendingChange(change);
  toasts[0].options.onDismiss();
  clock.timers[0].fn();
  assert.equal(undos, 1);
  assert.equal(commits, 0);
  clock.live()[0].fn();
  assert.equal(commits, 10, "the other pending change still commits on time");
});

test("the Undo window only runs while the page is visible", () => {
  const { sonner } = sonnerDouble((count) => `toast-${count}`);
  const { showUndoToast, syncUndoToastVisibility } = loadWebModule("../src/components/mobile/UndoToastProvider.tsx", {
    imports: { sonner }
  });
  const clock = undoClock();
  let commits = 0;
  showUndoToast({ message: "Marked done", onUndo() {}, onCommit() { commits += 1; } }, clock);
  clock.advance(3000);
  syncUndoToastVisibility(true);
  assert.equal(clock.live().length, 0);
  clock.advance(60_000);
  syncUndoToastVisibility(false);
  assert.deepEqual(clock.live().map(({ ms }) => ms), [2000], "time away from the tab does not use up the Undo window");
  assert.equal(commits, 0);
  clock.live()[0].fn();
  assert.equal(commits, 1);
});

function paletteHarness(requests, pushed, refreshed, window, { document = { querySelector() { return null; } }, pathname = "/dashboard" } = {}) {
  let component;
  const react = {
    useState: (initial) => component.useState(initial),
    useEffect: (effect) => { component.effects.push(effect); }
  };
  const command = {
    Dialog: "dialog",
    Input: "input",
    List: "list",
    Empty: "empty",
    Loading: "loading",
    Group: "group",
    Item: "item"
  };
  const { CommandPalette } = loadWebModule("../src/components/mobile/CommandPalette.tsx", {
    imports: {
      react,
      cmdk: { Command: command },
      "next/navigation": {
        usePathname: () => (typeof pathname === "function" ? pathname() : pathname),
        useRouter: () => ({
          push(href) { pushed.push(href); },
          refresh() { refreshed.push(1); }
        })
      },
      "@/lib/api": {
        scopedApiFetch: (artistId) => async (path, init) => {
          requests.push({ artistId, path, method: init?.method ?? "GET" });
          if (path === "/venues") return [{ id: "Hall-1", name: "Example Hall", city: "Austin" }, { id: "x", name: "Other Room" }];
          if (path === "/events") return [
            { id: "gig-1", title: "Saturday Set", type: "gig", venue: { name: "Example Hall" } },
            { id: "reh-1", title: "Practice", type: "rehearsal" }
          ];
          throw new Error(`unexpected ${path}`);
        },
        apiFetch: async (path, init) => {
          requests.push({ path, method: init?.method ?? "GET", json: init?.json ?? null });
          if (path === "/auth/session/artist") return { ok: true };
          throw new Error(`unexpected ${path}`);
        }
      },
      "./command-palette-items": items
    },
    globals: { window, document, AbortController, Event }
  });
  component = mountComponent(CommandPalette);
  component.effects = [];
  return { component, command };
}

test("command palette opens from Ctrl+K and Meta+K and jumps without sending", async () => {
  const requests = [];
  const pushed = [];
  const refreshed = [];
  const listeners = new Map();
  const window = {
    location: { pathname: "/dashboard" },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener() {},
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    }
  };
  const { component, command } = paletteHarness(requests, pushed, refreshed, window);
  const props = {
    artistId: "rad",
    currentArtistId: "rad",
    showTeamLink: true,
    bands: [{ artistId: "rad", artistName: "Rad Dad" }, { artistId: "stale", artistName: "Stalemate" }]
  };
  const closed = component.render(props);
  for (const effect of component.effects.splice(0)) effect();
  assert.equal(walk(closed).find((node) => node.type === command.Dialog).props.open, false);

  const prevented = [];
  const fire = (extra) => listeners.get("keydown")[0]({
    key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false,
    preventDefault() { prevented.push(1); },
    ...extra
  });
  fire({ ctrlKey: true });
  let tree = component.render(props);
  assert.equal(prevented.length, 1);
  assert.equal(walk(tree).find((node) => node.type === command.Dialog).props.open, true);
  fire({ metaKey: true });
  tree = component.render(props);
  assert.equal(walk(tree).find((node) => node.type === command.Dialog).props.open, false);
  fire({ ctrlKey: true });
  tree = component.render(props);
  for (const effect of component.effects.splice(0)) effect();
  await new Promise((resolve) => setImmediate(resolve));
  tree = component.render(props);

  const input = walk(tree).find((node) => node.type === command.Input);
  assert.equal(input.props["aria-label"], "Jump to");
  assert.match(input.props.className, /h-11/);
  assert.match(walk(tree).find((node) => node.type === command.List).props.className, /overflow-x-hidden/);
  assert.match(walk(tree).find((node) => node.type === command.Dialog).props.contentClassName, /100vw-1\.5rem/);

  const rows = walk(tree).filter((node) => node.type === command.Item);
  const labels = rows.map(text);
  for (const label of ["Home", "Approvals", "Shows", "Venues", "Bands", "Settings", "Example Hall", "Saturday Set", "Stalemate"]) {
    assert.ok(labels.some((row) => row.includes(label)), label);
  }
  assert.equal(labels.some((row) => row.includes("Practice")), false);
  rows.find((node) => node.props.value === "page-today").props.onSelect("page-today");
  rows.find((node) => node.props.value === "page-inbox").props.onSelect("page-inbox");
  const venue = rows.find((node) => node.props.value === "venue-Hall-1");
  venue.props.onSelect(String(venue.props.value).toLowerCase());
  rows.find((node) => node.props.value === "show-gig-1").props.onSelect("show-gig-1");
  assert.deepEqual(pushed, ["/dashboard", "/approvals", "/venues?venue=Hall-1", "/operations/events/gig-1"]);
  assert.ok(requests.length >= 2);
  assert.ok(requests.every((request) => request.method === "GET" && (request.path === "/venues" || request.path === "/events")));

  rows.find((node) => node.props.value === "page-approval-preview").props.onSelect("page-approval-preview");
  rows.find((node) => node.props.value === "band-stale").props.onSelect("band-stale");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(requests.at(-1))), {
    path: "/auth/session/artist",
    method: "POST",
    json: { artistId: "stale" }
  });
  assert.equal(pushed.at(-1), "/band");
  assert.equal(refreshed.length, 1);
  assert.equal(requests.some((request) => String(request.path).includes("execute") || String(request.path).includes("approve")), false);
});

test("approval preview defers and archives locally, and Undo restores the draft", async () => {
  const requests = [];
  const listeners = new Map();
  const window = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener() {},
    dispatchEvent(event) { listeners.get(event.type)?.(event); }
  };
  let component;
  let toastOptions = null;
  const react = {
    useCallback: callback => callback,
    useState: (initial) => component.useState(initial),
    useEffect: (effect) => { component.effects.push(effect); }
  };
  const { ApprovalPreviewSheet } = loadWebModule("../src/components/mobile/ApprovalPreviewSheet.tsx", {
    imports: {
      react,
      "@storyboard/shared": shared,
      "next/link": { default: "a" },
      "@/lib/api": {
        scopedApiFetch: (artistId) => async (path, init) => {
          requests.push({ artistId, path, method: init?.method ?? "GET" });
          return {
            capabilities: { canDecide: true, canExecute: true, canReconcile: false },
            pendingDecision: [{
              id: "a1",
              title: "Draft reply a1",
              status: "pending",
              actionType: "outbound_email_batch",
              payload: { drafts: [{ message: { to: "booker@example.com", subject: "Re: a1", body: "Saturday works." } }] }
            }]
          };
        }
      },
      "./command-palette-items": items,
      "./BottomSheet": { BottomSheet: "sheet" },
      "./UndoToastProvider": {
        showUndoToast(options) { toastOptions = options; return 1; },
        undoPendingChange(options) { undoneFromSheet.push(options); options.onUndo(); }
      }
    },
    globals: { window, AbortController }
  });
  const undoneFromSheet = [];
  component = mountComponent(ApprovalPreviewSheet);
  component.effects = [];
  const props = { artistId: "rad" };
  component.render(props);
  for (const effect of component.effects.splice(0)) effect();
  listeners.get(items.OPEN_APPROVAL_PREVIEW_EVENT)({ type: items.OPEN_APPROVAL_PREVIEW_EVENT });
  let tree = component.render(props);
  for (const effect of component.effects.splice(0)) effect();
  await new Promise((resolve) => setImmediate(resolve));
  tree = component.render(props);

  const sheet = walk(tree).find((node) => node.type === "sheet");
  assert.equal(sheet.props.open, true);
  assert.match(sheet.props.description, /Nothing is sent and no decision is recorded/);
  assert.match(walk(tree).map(text).join(" "), /Draft reply a1/);
  assert.match(walk(tree).map(text).join(" "), /Re: a1/);
  assert.equal(walk(tree).map(text).join(" ").includes("booker@example.com"), false);
  assert.equal(buttons(tree, "Defer").length, 1);
  buttons(tree, "Defer")[0].props.onClick();
  tree = component.render(props);
  assert.match(toastOptions.message, /Deferred: Draft reply a1/);
  assert.match(toastOptions.description, /Nothing is sent and no decision is recorded/);
  assert.match(walk(tree).map(text).join(" "), /Use Undo within 5 seconds/);
  assert.equal(buttons(tree, "Defer").length, 0);
  toastOptions.onUndo();
  tree = component.render(props);
  assert.equal(buttons(tree, "Defer").length, 1);
  buttons(tree, "Defer")[0].props.onClick();
  tree = component.render(props);
  const sheetUndo = buttons(tree, "Undo");
  assert.equal(sheetUndo.length, 1, "the sheet covers the toast, so it carries its own Undo");
  assert.match(sheetUndo[0].props.className, /\bmin-h-11\b/);
  assert.match(sheetUndo[0].props.className, /\bmin-w-11\b/);
  sheetUndo[0].props.onClick();
  assert.equal(undoneFromSheet.length, 1);
  assert.equal(undoneFromSheet[0], toastOptions, "the sheet undoes the same change its toast shows");
  tree = component.render(props);
  assert.equal(buttons(tree, "Defer").length, 1);
  assert.equal(buttons(tree, "Undo").length, 0);
  buttons(tree, "Archive")[0].props.onClick();
  tree = component.render(props);
  assert.match(toastOptions.message, /Archived: Draft reply a1/);
  toastOptions.onCommit();
  tree = component.render(props);
  assert.match(walk(tree).map(text).join(" "), /Nothing waiting on you/);
  assert.equal(buttons(tree, "Archive").length, 0);
  assert.deepEqual(requests.map((request) => [request.path, request.method]), [["/approvals/work-queue", "GET"]]);
  assert.doesNotMatch(readSource("components/mobile/ApprovalPreviewSheet.tsx"), /\/approve|\/reject|\/execute|send:\s*true/);
});

test("the empty approval preview still says a social post waits for an Admin", async () => {
  const read = async (patch) => {
    let component;
    let openSheet;
    const effects = [];
    const { ApprovalPreviewSheet } = loadWebModule("../src/components/mobile/ApprovalPreviewSheet.tsx", {
      imports: {
        react: { useCallback: (callback) => callback, useState: (initial) => component.useState(initial), useEffect: (effect) => { effects.push(effect); } },
        "@storyboard/shared": shared,
        "next/link": { default: "a" },
        "@/lib/api": { scopedApiFetch: () => async () => ({ capabilities: { canDecide: false, canExecute: false, canReconcile: false }, pendingDecision: [], ...patch }) },
        "./BottomSheet": { BottomSheet: "sheet" },
        "./UndoToastProvider": { showUndoToast() { return 1; }, undoPendingChange() {} }
      },
      globals: { window: { addEventListener(_type, listener) { openSheet = listener; }, removeEventListener() {} }, AbortController }
    });
    component = mountComponent(ApprovalPreviewSheet);
    const settle = async () => {
      const tree = component.render({ artistId: "example-band" });
      for (const effect of effects.splice(0)) effect();
      await new Promise((resolve) => setImmediate(resolve));
      return tree;
    };
    await settle();
    openSheet();
    await settle();
    return walk(await settle()).map(text).join(" ");
  };
  const waiting = await read({ waitingForAdmin: 2 });
  assert.match(waiting, /Nothing waiting on you\./);
  assert.match(waiting, /2 social posts are waiting for an Admin\. Only an Admin can approve, run or check social posts\./);
  assert.doesNotMatch(waiting, /member or owner can approve/, "the same sheet must not say a member can approve it");
  assert.doesNotMatch(await read({}), /waiting for an Admin/);
});

test("Cmd+K and Ctrl+K stay closed while Stage Mode is on screen, and the preview sheet is not mounted", () => {
  const stageNode = { nodeType: 1 };
  const route = { pathname: "/dashboard", stageDom: true };
  const listeners = new Map();
  const window = {
    location: route,
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener() {},
    dispatchEvent() {}
  };
  const document = {
    body: {},
    querySelector(selector) { return selector === "[data-stage-view]" && route.stageDom ? stageNode : null; }
  };
  const { component, command } = paletteHarness([], [], [], window, { document, pathname: () => route.pathname });
  const props = { artistId: "rad", currentArtistId: "rad", showTeamLink: false, bands: [] };
  component.render(props);
  for (const effect of component.effects.splice(0)) effect();
  const prevented = [];
  const fire = (extra) => listeners.get("keydown")[0]({
    key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false,
    preventDefault() { prevented.push(1); },
    ...extra
  });
  fire({ ctrlKey: true });
  fire({ metaKey: true });
  const tree = component.render(props);
  assert.equal(walk(tree).find((node) => node.type === command.Dialog).props.open, false);
  assert.equal(prevented.length, 0);
  route.stageDom = false;
  route.pathname = "/setlists/set-1/stage";
  fire({ ctrlKey: true });
  assert.equal(component.render(props).props ? walk(component.render(props)).find((node) => node.type === command.Dialog).props.open : false, false);
  route.stageDom = false;
  route.pathname = "/dashboard";
  fire({ ctrlKey: true });
  assert.equal(walk(component.render(props)).find((node) => node.type === command.Dialog).props.open, true);
  route.pathname = "/setlists/set-1/stage";
  component.render(props);
  for (const effect of component.effects.splice(0)) effect();
  assert.equal(walk(component.render(props)).find((node) => node.type === command.Dialog).props.open, false);

  let gate;
  const react = {
    useState: (initial) => gate.useState(initial),
    useEffect: (effect) => { gate.effects.push(effect); }
  };
  const { MobileChromeGate } = loadWebModule("../src/components/mobile/MobileChromeGate.tsx", {
    imports: {
      react,
      "next/navigation": { usePathname: () => "/dashboard" },
      "./command-palette-items": items
    },
    globals: {
      document: { body: {}, querySelector: (selector) => selector === "[data-stage-view]" ? stageNode : null },
      MutationObserver: class { observe() {} disconnect() {} }
    }
  });
  gate = mountComponent(MobileChromeGate);
  gate.effects = [];
  const hidden = gate.render({ children: { type: "approval-preview", props: {} } });
  assert.equal(hidden, null);

  const { MobileChromeGate: OpenGate } = loadWebModule("../src/components/mobile/MobileChromeGate.tsx", {
    imports: {
      react: {
        useState: (initial) => [initial, () => {}],
        useEffect: () => {}
      },
      "next/navigation": { usePathname: () => "/dashboard" },
      "./command-palette-items": items
    },
    globals: { document: { querySelector() { return null; }, body: {} } }
  });
  const shown = OpenGate({ children: "Approval preview" });
  assert.equal(shown.props["data-app-chrome"], true);
  assert.equal(shown.props.className, "contents");
  assert.equal(shown.props.children, "Approval preview");
});

test("shell wires the toast provider, palette, preview sheet, and 44px triggers", () => {
  const layout = readSource("app/layout.tsx");
  const shell = readSource("components/app-shell.tsx");
  const sidebar = readSource("components/app-sidebar.tsx");
  assert.match(layout, /<UndoToastProvider>\{children\}<\/UndoToastProvider>/);
  assert.match(shell, /<MobileChromeGate>/);
  assert.match(shell, /<CommandPalette[\s\S]*artistId=\{artistId \?\? null\}/);
  assert.match(shell, /<ApprovalPreviewSheet artistId=\{artistId \?\? null\} \/>/);
  assert.match(readSource("components/mobile/MobileChromeGate.tsx"), /data-app-chrome/);
  assert.match(shell, /<div className="flex min-h-screen">\s*<a[\s\S]*?Skip to content/);
  assert.equal(items.OPEN_COMMAND_PALETTE_EVENT, "storyboard:open-command-palette");
  assert.equal(items.OPEN_APPROVAL_PREVIEW_EVENT, "storyboard:open-approval-preview");
  assert.match(sidebar, /OPEN_COMMAND_PALETTE_EVENT/);
  assert.match(sidebar, /aria-keyshortcuts="Control\+K Meta\+K"/);
  assert.match(sidebar, /min-h-11 min-w-11/);
  assert.match(sidebar, /<SearchButton onOpen=\{close\}/);
  assert.equal(items.scorePaletteEntry("ask-duder", "what is next?"), 0.1);
  assert.match(readSource("components/mobile/CommandPalette.tsx"), /OPEN_ASK_MANAGER_EVENT, \{ detail: query \}/);
});
