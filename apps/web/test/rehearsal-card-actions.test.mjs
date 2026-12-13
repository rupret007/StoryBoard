import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { elements, loadWebModule } from "./component-harness.mjs";

const { buildRehearsalCalendarIcs, canBuildRehearsalCalendarIcs, formatRehearsalCopyText, rehearsalDirectionsUrl, rehearsalStillListed } = loadWebModule("../src/lib/rehearsal-tools.ts");

const START = "2026-12-09T01:00:00.000Z";
const NOW_MS = Date.parse("2026-12-12T20:00:00.000Z");

function assertPlain(text) {
  assert.equal(typeof text, "string");
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === 0x0a) continue;
    assert.equal(code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029, false, `control ${code}`);
  }
  assert.equal(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text), false);
  assert.equal(text.includes("mailto:"), false);
  assert.equal(text.includes("sms:"), false);
}

function unfold(ics) {
  return ics.replace(/\r\n[ \t]/g, "");
}

function field(ics, name) {
  return unfold(ics).split("\r\n").find((line) => line.startsWith(`${name}:`))?.slice(name.length + 1) ?? "";
}

test("copy text keeps recorded rehearsal fields and drops contact details", () => {
  const full = formatRehearsalCopyText({
    id: "reh-secret",
    title: "Thursday\r\nrun-through\u202e",
    startsAt: START,
    endsAt: "2026-12-09T03:00:00.000Z",
    timezone: "America/Chicago",
    locationName: "Practice Room",
    notes: "pat@example.test\n555-010-0199\nsk-abcdefghijklmnop",
    rsvp: { available: 3, unavailable: 1, tentative: 0, unknown: 1 },
    availableMembers: ["Pat Example"],
    myMemberId: "member-secret"
  });
  assertPlain(full);
  assert.equal(full, [
    "Thursday run-through",
    "Tue, Dec 8, 2026, 7:00 PM CST",
    "Practice Room",
    "3 of 5 in"
  ].join("\n"));
  assert.equal(full.includes("pat@example.test"), false);
  assert.equal(full.includes("555-010-0199"), false);
  assert.equal(full.includes("sk-abcdefghijklmnop"), false);
  assert.equal(full.includes("Pat Example"), false);
  assert.equal(full.includes("reh-secret"), false);
  assert.equal(full.includes("member-secret"), false);

  const missing = formatRehearsalCopyText({
    title: "pat@example.test",
    startsAt: START,
    timezone: "Not/AZone",
    locationName: "  \n  ",
    notes: "Bearer secret-token-value"
  });
  assertPlain(missing);
  assert.match(missing, /^Rehearsal\n/);
  assert.match(missing, /7:00 PM/);
  assert.match(missing, /CST/);
  assert.equal(missing.includes("pat@example.test"), false);
  assert.equal(missing.includes("Practice"), false);
  assert.equal(missing.split("\n").some((line) => line.trim() === ""), false);

  const leakedLocation = formatRehearsalCopyText({
    title: "Run-through",
    startsAt: START,
    timezone: "America/Chicago",
    locationName: "Call 555-010-0199"
  });
  assert.equal(leakedLocation.includes("555"), false);
  assert.match(leakedLocation, /^Run-through\n/);

  const hiddenEmail = formatRehearsalCopyText({
    title: "pat\u200B@example.test",
    startsAt: START,
    timezone: "America/Chicago",
    locationName: "Call 555\u200B-010-0199"
  });
  assertPlain(hiddenEmail);
  assert.equal(hiddenEmail.includes("pat@example.test"), false);
  assert.equal(hiddenEmail.includes("@"), false);
  assert.equal(hiddenEmail.includes("555"), false);
  assert.match(hiddenEmail, /^Rehearsal\n/);

  const softHyphen = formatRehearsalCopyText({
    title: "bob@exa\u00ADmple.com",
    startsAt: START,
    timezone: "America/Chicago",
    locationName: "214\u00AD555\u00AD1234"
  });
  assertPlain(softHyphen);
  assert.equal(softHyphen.includes("bob@"), false);
  assert.equal(softHyphen.includes("@"), false);
  assert.equal(softHyphen.includes("214"), false);
  assert.match(softHyphen, /^Rehearsal\n/);

  const bidiEmail = formatRehearsalCopyText({
    title: "bob@exa\u202Emple.com",
    startsAt: START,
    timezone: "America/Chicago",
    locationName: "Room A"
  });
  assert.equal(bidiEmail.includes("bob@"), false);
  assert.equal(bidiEmail.includes("@"), false);
  assert.match(bidiEmail, /^Rehearsal\n/);
  assert.match(bidiEmail, /Room A/);
});

test("calendar visibility checks the start without building the file", () => {
  const starts = [
    { startsAt: START },
    { startsAt: "  2026-12-09T01:00:00.000Z  " },
    { startsAt: "not-a-date" },
    { startsAt: "   " },
    { startsAt: null }
  ];
  assert.equal(canBuildRehearsalCalendarIcs(starts[0]), true);
  assert.equal(canBuildRehearsalCalendarIcs(starts[1]), false);
  assert.equal(canBuildRehearsalCalendarIcs(starts[2]), false);
  assert.equal(canBuildRehearsalCalendarIcs(starts[3]), false);
  assert.equal(canBuildRehearsalCalendarIcs(starts[4]), false);
  assert.equal(canBuildRehearsalCalendarIcs(null), false);
  assert.equal(canBuildRehearsalCalendarIcs({}), false);
  for (const row of starts) {
    assert.equal(canBuildRehearsalCalendarIcs(row), buildRehearsalCalendarIcs(row) != null);
  }
  const client = readFileSync(fileURLToPath(new URL("../src/app/(app)/rehearsals/rehearsals-client.tsx", import.meta.url)), "utf8");
  assert.equal(client.includes("canBuildRehearsalCalendarIcs(row)"), true);
  assert.equal(client.includes("Boolean(buildRehearsalCalendarIcs(row))"), false);
  assert.equal(client.includes("buildRehearsalCalendarIcs(row, new Date())"), true);
});

test("an in-progress rehearsal stays listed until its end, or two hours when the end is unusable", () => {
  const now = NOW_MS;
  assert.equal(rehearsalStillListed({ startsAt: "2026-12-12T19:00:00.000Z", endsAt: "2026-12-12T21:00:00.000Z" }, now), true);
  assert.equal(rehearsalStillListed({ startsAt: "2026-12-12T21:00:00.000Z", endsAt: "2026-12-12T23:00:00.000Z" }, now), true);
  assert.equal(rehearsalStillListed({ startsAt: "2026-12-12T19:30:00.000Z", endsAt: "2026-12-12T19:00:00.000Z" }, now), true);
  assert.equal(rehearsalStillListed({ startsAt: "2026-12-12T19:30:00.000Z", endsAt: null }, now), true);
  assert.equal(rehearsalStillListed({ startsAt: "2026-12-12T16:00:00.000Z", endsAt: "2026-12-12T17:00:00.000Z" }, now), false);
  assert.equal(rehearsalStillListed({ startsAt: "2026-12-12T17:00:00.000Z", endsAt: null }, now), false);
  assert.equal(rehearsalStillListed({ startsAt: "2026-12-12T17:00:00.000Z", endsAt: "2026-12-12T16:00:00.000Z" }, now), false);
  assert.equal(rehearsalStillListed({ startsAt: "2026-12-12T20:00:00.000Z", endsAt: "2026-12-12T20:00:00.000Z" }, now), true);
  assert.equal(rehearsalStillListed({ startsAt: "not-a-date", endsAt: "2026-12-12T23:00:00.000Z" }, now), false);
});

test("rehearsal calendar files escape text, keep DTEND at or after DTSTART, and omit contact details", () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  const early = buildRehearsalCalendarIcs({
    id: "reh-1",
    title: "Room A, B; C\\D\r\nBEGIN:VEVENT",
    startsAt: "2026-12-13T01:00:00.000Z",
    endsAt: "2026-12-13T00:00:00.000Z",
    timezone: "America/Chicago",
    locationName: "Hall, A; B\\C",
    notes: "pat@example.test"
  }, now);
  assert.match(early, /\r\n/);
  const text = unfold(early);
  assert.equal(text.split("\r\n").filter((line) => line === "BEGIN:VEVENT").length, 1);
  assert.match(text, /SUMMARY:Room A\\, B\\; C\\\\D BEGIN:VEVENT/);
  assert.match(text, /LOCATION:Hall\\, A\\; B\\\\C/);
  assert.equal(field(early, "DTSTART"), "20261213T010000Z");
  assert.equal(field(early, "DTEND"), "20261213T030000Z");
  assert.ok(field(early, "DTEND") >= field(early, "DTSTART"));
  assert.equal(text.includes("pat@example.test"), false);
  assert.match(text, /UID:storyboard-event-reh-1@storyboard\.local/);

  const same = buildRehearsalCalendarIcs({ id: "reh-1", title: "Rehearsal", startsAt: START, endsAt: START }, now);
  assert.equal(field(same, "DTSTART"), field(same, "DTEND"));

  const later = buildRehearsalCalendarIcs({
    id: "reh-1",
    title: "Rehearsal",
    startsAt: "2026-12-13T01:00:00.000Z",
    endsAt: "2026-12-13T04:00:00.000Z"
  }, now);
  assert.equal(field(later, "DTEND"), "20261213T040000Z");
  assert.ok(field(later, "DTEND") > field(later, "DTSTART"));

  const secret = buildRehearsalCalendarIcs({
    id: "reh-1",
    title: "Thursday",
    startsAt: START,
    locationName: "pat@example.test",
    notes: "555-010-0199 sk-abcdefghijklmnop"
  }, now);
  assert.equal(unfold(secret).includes("LOCATION:"), false);
  assert.equal(secret.includes("pat@"), false);
  assert.equal(secret.includes("555"), false);
  assert.equal(secret.includes("sk-"), false);

  const longTitle = `${"Night".repeat(20)} rehearsal`;
  const folded = buildRehearsalCalendarIcs({ id: "reh-1", title: longTitle, startsAt: START }, now);
  assert.match(folded, /\r\n /);
  assert.match(unfold(folded), new RegExp(`SUMMARY:${longTitle}`));
});

test("directions use an encoded maps link only when a safe location is recorded", () => {
  const href = rehearsalDirectionsUrl("Practice Room & Hall");
  assert.equal(href, `https://maps.google.com/?q=${encodeURIComponent("Practice Room & Hall")}`);
  assert.equal(new URL(href).hostname, "maps.google.com");
  assert.equal(rehearsalDirectionsUrl(null), null);
  assert.equal(rehearsalDirectionsUrl("   "), null);
  assert.equal(rehearsalDirectionsUrl("\n\t"), null);
  assert.equal(rehearsalDirectionsUrl("pat@example.test"), null);
});

function createHooks() {
  const state = [];
  const refs = [];
  const effects = [];
  let cursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let rendering = false;
  let rerender = false;
  return {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], (value) => {
        const next = typeof value === "function" ? value(state[index]) : value;
        if (!Object.is(state[index], next)) {
          state[index] = next;
          if (rendering) rerender = true;
        }
      }];
    },
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot();
    },
    useEffect(fn, deps) {
      const index = effectCursor++;
      const prev = effects[index];
      const dirty = !prev || !sameDeps(prev.deps, deps);
      effects[index] = { fn, deps, cleanup: prev?.cleanup, dirty, ran: prev?.ran === true };
    },
    render(Component, props) {
      rendering = true;
      try {
        for (let attempt = 0; attempt < 25; attempt += 1) {
          cursor = 0;
          refCursor = 0;
          effectCursor = 0;
          rerender = false;
          const tree = Component(props);
          if (!rerender) return tree;
        }
        throw new Error("Rehearsals client did not settle");
      } finally {
        rendering = false;
      }
    },
    flush() {
      for (const effect of effects) {
        if (!effect || (effect.ran && !effect.dirty)) continue;
        effect.cleanup?.();
        const cleanup = effect.fn();
        effect.cleanup = typeof cleanup === "function" ? cleanup : undefined;
        effect.dirty = false;
        effect.ran = true;
      }
    },
    dispose() {
      for (const effect of effects) effect?.cleanup?.();
    }
  };
}

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

function rehearsal(patch = {}) {
  return {
    id: "reh-1",
    title: "Thursday run-through",
    startsAt: "2026-12-13T01:00:00.000Z",
    endsAt: "2026-12-13T03:00:00.000Z",
    timezone: "America/Chicago",
    locationName: "Practice Room & Hall",
    notes: "pat@example.test 555-010-0199 sk-abcdefghijklmnop",
    rsvp: { available: 3, unavailable: 1, tentative: 0, unknown: 1 },
    myMemberId: "member-1",
    myResponse: null,
    availableMembers: ["Pat Example"],
    conflicts: [],
    ...patch
  };
}

const textOf = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join("");

function mountRehearsals({ rows = [rehearsal()], clipboard, documentStub, urlStub, pillTimers = [], revokeTimers = [] }) {
  const hooks = createHooks();
  const calls = [];
  const { RehearsalsClient } = loadWebModule("../src/app/(app)/rehearsals/rehearsals-client.tsx", {
    imports: {
      react: hooks,
      "next/link": { default: "a" },
      "@storyboard/ui": { SurfaceCard: "section" },
      "./rehearsal-suggestions": { FindRehearsalTime: "div" },
      "@/lib/api": {
        apiFetch: async (path, options) => {
          calls.push({ path, artistId: options?.artistId });
          return rows.filter((row) => options?.artistId !== "band-b" || row.artistId === "band-b");
        }
      }
    },
    globals: {
      Date,
      AbortController,
      navigator: { clipboard },
      setTimeout(fn, ms) {
        const entry = { fn, ms, cleared: false };
        pillTimers.push(entry);
        return entry;
      },
      clearTimeout(entry) {
        if (entry) entry.cleared = true;
      },
      window: {
        setTimeout(fn, ms) {
          const entry = { fn, ms };
          revokeTimers.push(entry);
          return entry;
        }
      },
      document: documentStub,
      URL: urlStub,
      Blob
    }
  });
  return {
    hooks,
    calls,
    pillTimers,
    revokeTimers,
    render(props) {
      return elements(hooks.render(RehearsalsClient, props));
    },
    root(props) {
      return hooks.render(RehearsalsClient, props);
    }
  };
}

function locate(node, pred, ancestors = []) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = locate(child, pred, ancestors);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  if (pred(node)) return { node, ancestors };
  const children = node.props?.children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const found = locate(child, pred, [...ancestors, node]);
    if (found) return found;
  }
  return null;
}

function calendarDoubles() {
  const created = [];
  const revoked = [];
  const clicked = [];
  const documentStub = {
    body: { appendChild() {}, removeChild() {} },
    createElement() {
      const node = {
        href: "",
        download: "",
        rel: "",
        click() { clicked.push({ href: node.href, download: node.download }); },
        remove() {}
      };
      return node;
    }
  };
  const urlStub = {
    createObjectURL(blob) {
      const url = `blob:rehearsal-${created.length}`;
      created.push(blob);
      return url;
    },
    revokeObjectURL(url) { revoked.push(url); }
  };
  return { created, revoked, clicked, documentStub, urlStub };
}

async function settle(view) {
  view.hooks.flush();
  await new Promise((resolve) => setImmediate(resolve));
}

test("upcoming cards keep an in-progress rehearsal and offer 44px actions", async () => {
  const originalNow = Date.now;
  Date.now = () => NOW_MS;
  try {
    const rows = [
      rehearsal({ id: "going", title: "Still going", startsAt: "2026-12-12T19:00:00.000Z", endsAt: "2026-12-12T21:00:00.000Z", myMemberId: "member-1" }),
      rehearsal({ id: "over", title: "Already over", startsAt: "2026-12-12T16:00:00.000Z", endsAt: "2026-12-12T17:00:00.000Z", myMemberId: null, locationName: null }),
      rehearsal({ id: "open-ended", title: "No end yet", startsAt: "2026-12-12T19:30:00.000Z", endsAt: "2026-12-12T19:00:00.000Z", myMemberId: null, locationName: "  " }),
      rehearsal({ id: "expired", title: "Two hours gone", startsAt: "2026-12-12T17:00:00.000Z", endsAt: null, myMemberId: null })
    ];
    const doubles = calendarDoubles();
    const view = mountRehearsals({ rows, clipboard: { writeText: async () => {} }, ...doubles });
    const props = { artistId: "band-a", canManage: true };
    view.render(props);
    await settle(view);
    const tree = view.render(props);
    const titles = tree.filter((node) => node.type === "h3").map(textOf);
    assert.deepEqual(titles, ["Still going", "No end yet"]);
    assert.equal(titles.includes("Already over"), false);
    assert.equal(titles.includes("Two hours gone"), false);

    const actions = tree.find((node) => node.props?.["data-testid"] === "rehearsal-actions-going");
    assert.match(actions.props.className, /flex-wrap/);
    assert.match(actions.props.className, /min-w-0/);
    const yes = tree.find((node) => node.type === "button" && textOf(node) === "Yes");
    const no = tree.find((node) => node.type === "button" && textOf(node) === "No");
    assert.match(yes.props.className, /min-h-11/);
    assert.match(no.props.className, /min-h-11/);
    assert.equal(tree.filter((node) => node.type === "button" && textOf(node) === "Yes").length, 1);

    const calendar = tree.find((node) => node.props?.["data-testid"] === "add-rehearsal-calendar-going");
    const copy = tree.find((node) => node.props?.["data-testid"] === "copy-rehearsal-going");
    const directions = tree.find((node) => node.props?.["data-testid"] === "rehearsal-directions-going");
    for (const control of [calendar, copy, directions]) assert.match(control.props.className, /min-h-11/);
    assert.equal(directions.props.target, "_blank");
    assert.equal(directions.props.rel, "noopener noreferrer");
    assert.equal(directions.props.href, `https://maps.google.com/?q=${encodeURIComponent("Practice Room & Hall")}`);
    assert.equal(tree.some((node) => node.props?.["data-testid"] === "rehearsal-directions-open-ended"), false);

    const hidden = mountRehearsals({
      rows: [rehearsal({ myMemberId: null })],
      clipboard: { writeText: async () => {} },
      ...calendarDoubles()
    });
    hidden.render({ artistId: "band-a", canManage: true });
    await settle(hidden);
    const withoutMember = hidden.render({ artistId: "band-a", canManage: true });
    assert.equal(withoutMember.some((node) => textOf(node) === "Yes"), false);

    const viewer = mountRehearsals({ rows: [rehearsal()], clipboard: { writeText: async () => {} }, ...calendarDoubles() });
    viewer.render({ artistId: "band-a", canManage: false });
    await settle(viewer);
    const readOnly = viewer.render({ artistId: "band-a", canManage: false });
    assert.equal(readOnly.some((node) => textOf(node) === "Yes"), false);
    assert.equal(readOnly.some((node) => node.props?.["data-testid"] === "copy-rehearsal-reh-1"), true);
  } finally {
    Date.now = originalNow;
  }
});

test("add to calendar revokes the blob after a second, and immediately if the click throws", async (t) => {
  const originalNow = Date.now;
  Date.now = () => NOW_MS;
  t.after(() => { Date.now = originalNow; });
  const doubles = calendarDoubles();
  const revokeTimers = [];
  const view = mountRehearsals({
    clipboard: { writeText: async () => {} },
    revokeTimers,
    ...doubles
  });
  const props = { artistId: "band-a", canManage: true };
  view.render(props);
  await settle(view);
  const add = view.render(props).find((node) => node.props?.["data-testid"] === "add-rehearsal-calendar-reh-1");
  add.props.onClick();
  assert.equal(doubles.created.length, 1);
  assert.equal(doubles.created[0].type, "text/calendar;charset=utf-8");
  assert.equal(doubles.clicked[0].download, "2026-12-12-thursday-run-through.ics");
  assert.equal(doubles.revoked.length, 0);
  assert.equal(revokeTimers.length, 1);
  assert.equal(revokeTimers[0].ms, 1000);
  const body = await doubles.created[0].text();
  assert.match(body, /BEGIN:VCALENDAR\r\n/);
  assert.ok(field(body, "DTEND") >= field(body, "DTSTART"));
  assert.equal(body.includes("pat@example.test"), false);
  revokeTimers[0].fn();
  assert.deepEqual(doubles.revoked, [doubles.clicked[0].href]);

  doubles.documentStub.createElement = () => ({
    href: "",
    download: "",
    rel: "",
    click() { throw new Error("click failed"); },
    remove() {}
  });
  add.props.onClick();
  assert.equal(revokeTimers.length, 1);
  assert.equal(doubles.revoked.length, 2);
  assert.equal(doubles.revoked[1], "blob:rehearsal-1");
});

test("a rejected clipboard shows a dismissible rehearsal textarea and a band switch clears it", async (t) => {
  const originalNow = Date.now;
  Date.now = () => NOW_MS;
  t.after(() => { Date.now = originalNow; });
  const pillTimers = [];
  const view = mountRehearsals({
    clipboard: { writeText: async () => { throw new Error("clipboard unavailable"); } },
    pillTimers,
    ...calendarDoubles()
  });
  const props = { artistId: "band-a", canManage: true };
  view.render(props);
  await settle(view);
  view.render(props).find((node) => node.props?.["data-testid"] === "copy-rehearsal-reh-1").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const tree = view.root(props);
  const box = locate(tree, (node) => node.props?.["data-testid"] === "copy-rehearsal-fallback-reh-1");
  assert.equal(box.node.type, "textarea");
  assert.equal(box.node.props.readOnly, true);
  assert.match(box.node.props.className, /min-h-11/);
  assert.match(box.node.props.value, /Thursday run-through/);
  assert.match(box.node.props.value, /3 of 5 in/);
  assert.equal(box.node.props.value.includes("pat@example.test"), false);
  assert.equal(box.node.props.value.includes("Pat Example"), false);
  assert.equal(box.ancestors.some((node) => node.type === "details" || node.type === "summary"), false);
  const dismiss = locate(tree, (node) => node.props?.["data-testid"] === "copy-rehearsal-dismiss-reh-1");
  assert.equal(dismiss.node.type, "button");
  assert.equal(textOf(dismiss.node), "Dismiss");
  assert.match(dismiss.node.props.className, /min-h-11/);
  assert.equal(dismiss.ancestors.some((node) => node.type === "details" || node.type === "summary"), false);
  dismiss.node.props.onClick();
  assert.equal(locate(view.root(props), (node) => node.props?.["data-testid"] === "copy-rehearsal-fallback-reh-1"), null);

  view.render(props).find((node) => node.props?.["data-testid"] === "copy-rehearsal-reh-1").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(locate(view.root(props), (node) => node.props?.["data-testid"] === "copy-rehearsal-fallback-reh-1"));
  view.render({ artistId: "band-b", canManage: true });
  view.hooks.flush();
  assert.equal(locate(view.root({ artistId: "band-b", canManage: true }), (node) => String(node.props?.["data-testid"] ?? "").includes("copy-rehearsal-fallback")), null);
});

test("copy details writes the clipboard text and clears the Copied pill", async (t) => {
  const originalNow = Date.now;
  Date.now = () => NOW_MS;
  t.after(() => { Date.now = originalNow; });
  let copied = "";
  const pillTimers = [];
  const view = mountRehearsals({
    clipboard: { writeText: async (value) => { copied = value; } },
    pillTimers,
    ...calendarDoubles()
  });
  const props = { artistId: "band-a", canManage: true };
  view.render(props);
  await settle(view);
  view.render(props).find((node) => node.props?.["data-testid"] === "copy-rehearsal-reh-1").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const copiedView = view.render(props);
  assert.match(copied, /Thursday run-through/);
  assert.match(copied, /Practice Room & Hall/);
  assert.match(copied, /3 of 5 in/);
  assert.equal(copied.includes("pat@example.test"), false);
  assert.equal(textOf(copiedView.find((node) => node.props?.["data-testid"] === "copy-rehearsal-status-reh-1")), "Copied");
  assert.equal(copiedView.some((node) => node.props?.["data-testid"] === "copy-rehearsal-fallback-reh-1"), false);
  assert.equal(pillTimers.length, 1);
  assert.equal(pillTimers[0].ms, 2500);
  assert.equal(pillTimers[0].cleared, false);

  copiedView.find((node) => node.props?.["data-testid"] === "copy-rehearsal-reh-1").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pillTimers[0].cleared, true);
  assert.equal(pillTimers[1].ms, 2500);
  pillTimers[1].fn();
  assert.equal(view.render(props).some((node) => node.props?.["data-testid"] === "copy-rehearsal-status-reh-1"), false);

  view.render(props).find((node) => node.props?.["data-testid"] === "copy-rehearsal-reh-1").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const armed = pillTimers.at(-1);
  assert.equal(armed.cleared, false);
  view.hooks.dispose();
  assert.equal(armed.cleared, true);
});
