import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { defaultBandAutomationSettings, formatRecordedShowTime, showDayHref, stageModeHref } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const load = (name, imports = {}) => loadWebModule("../src/app/(app)/dashboard/" + name + ".tsx", {
  imports: { "next/link": { default: "a" }, "@storyboard/ui": { SurfaceCard: "section" }, ...imports }
});
const { HomeHub } = load("home-hub", {
  "../manager/ask-storyboard-panel": { AskStoryBoardPanel: "ask" },
  "./comment-alert": { CommentAlert: "comment-alert" },
  "./home-quick-actions": { HomeQuickActions: "actions" },
  "./home-scorecard": { Scorecard: "score" },
  "./home-automation-summary": { AutomationSummary: "automation" }
});
const { Scorecard } = load("home-scorecard");
const { AutomationSummary } = load("home-automation-summary");
const { HomeQuickActions } = load("home-quick-actions", {
  react: { useRef: () => ({ current: null }) },
  "@/components/controlled-automation-card": { CONTROLLED_AUTOMATION_HREF: "/settings#controlled-automation" }
});

test("only managers can ask, band changes remount interactions and foreign results stay hidden", () => {
  for (const role of ["owner", "member", "viewer"]) {
    const permissions = { isOwner: role === "owner", canManage: role !== "viewer" };
    const foreign = { artistId: "b" };
    const tree = elements(HomeHub({ ...permissions, artistId: "a", commentAlerts: foreign, scorecard: foreign, automation: foreign }));
    const alert = tree.find((node) => node.type === "comment-alert");
    assert.equal(Boolean(alert), role === "owner");
    if (alert) {
      assert.equal(alert.key, "a");
      assert.equal(alert.props.initial, null);
      assert.equal(Object.hasOwn(alert.props, "artistName"), false);
    }
    const ask = tree.find((node) => node.type === "ask");
    assert.equal(Boolean(ask), permissions.canManage);
    if (ask) {
      assert.equal(ask.key, "a");
      assert.equal(ask.props.variant, "home");
    }
    assert.equal(tree.find((node) => node.type === "actions").key, "a");
    for (const type of ["score", "automation"]) {
      const section = tree.find((node) => node.type === type);
      if (permissions.canManage) assert.equal(section.props.data, null);
      else assert.equal(section, undefined);
    }
    const actions = elements(HomeQuickActions(permissions));
    assert.deepEqual(actions.filter((node) => node.type === "a").map((node) => node.props.href), [
      "/social?tab=week", "/booking?tab=venues", permissions.isOwner ? "/settings#controlled-automation" : permissions.canManage ? "#home-automation" : "/setlists",
      "/booking?tab=replies", "/social?tab=inbox"
    ]);
  }
});

test("Home passes the current band name and its own comment alerts together", () => {
  const commentAlerts = { artistId: "a", reviews: [{ draftId: "d1", platform: "Instagram" }], truncated: false };
  const tree = elements(HomeHub({
    artistId: "a", artistName: "Band A", isOwner: true, canManage: true, commentAlerts, scorecard: null, automation: null
  }));
  const alert = tree.find((node) => node.type === "comment-alert");
  assert.equal(alert.props.artistName, "Band A");
  assert.equal(alert.props.initial, commentAlerts);
});

test("real zero, unsupported, disconnected, missing and sample results remain distinct", () => {
  const values = (data) => elements(Scorecard({ data })).filter((node) => node.type === "strong").map((node) => node.props.children);
  const live = { workspace: "live", venuesResearched: { state: "available", value: 0 },
    bookingReplies: { state: "not_connected" }, showsBooked: { state: "unavailable" },
    postsScheduled: { state: "not_tracked" }, postsPublished: { state: "available", value: 3 } };
  const tree = elements(Scorecard({ data: live }));
  assert.deepEqual(tree.filter(({ type }) => type === "span" || type === "h2" || type === "h3").map(({ props }) => props.children), [
    "Already handled", "All time", "Venues researched", "Booking emails sent", "Shows booked", "Posts published",
    "Other activity", "Posts scheduled", "Booking replies"
  ]);
  assert.deepEqual(values(live), [0, "Unavailable", "Unavailable", 3, "Not tracked yet", "Not connected"]);
  for (const data of [null, { ...live, workspace: "sample" }, { ...live, postsPublished: { state: "available", value: 0 } }]) {
    assert.equal(elements(Scorecard({ data })).some(({ props }) => props.children === "Already handled"), false);
  }
  assert.deepEqual(values(null), Array(6).fill("Unavailable"));
  const missing = elements(Scorecard({ data: null })).find(({ type }) => type === "details");
  assert.ok(missing && !missing.props.open);
  assert.equal(elements(missing).filter(({ type }) => type === "a").length, 6);
  assert.deepEqual(values({ ...live, workspace: "sample" }), []);
});

test("global pause overrides all levels, owners alone manage, and failure never implies approval", () => {
  const data = { canEdit: true, settings: { ...defaultBandAutomationSettings, pausedAll: true,
    socialPostsLevel: "DRAFT_ONLY", socialRepliesLevel: "AUTO_WITHIN_RULES" }, today: { booking_email_replies: 0, social_posts: 0, social_replies: 0 }, inQuietHours: false };
  for (const isOwner of [true, false]) {
    const tree = elements(AutomationSummary({ data, isOwner }));
    assert.deepEqual(tree.filter((node) => node.type === "dd").map((node) => node.props.children), Array(3).fill("Paused"));
    assert.equal(tree.some((node) => node.type === "a"), isOwner);
  }
  const failed = elements(AutomationSummary({ data: null, isOwner: true }));
  assert.equal(failed.find((node) => node.props.role === "status").props.children, "Automation status unavailable");
  assert.ok(!failed.some((node) => node.type === "dd"));
});

test("automatic channels require a complete set of nonnegative safe usage counts", () => {
  const today = { booking_email_replies: 0, social_posts: 1, social_replies: 2 };
  const render = (counts) => elements(AutomationSummary({ isOwner: true, data: {
    today: counts, inQuietHours: false, canEdit: true,
    settings: { ...defaultBandAutomationSettings, socialRepliesLevel: "AUTO_WITHIN_RULES" }
  } }));
  assert.equal(render(today).filter((node) => node.type === "dd").length, 3);
  for (const channel of Object.keys(today)) {
    for (const value of [undefined, null, "0", -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      const counts = { ...today, [channel]: value };
      if (value === undefined) delete counts[channel];
      const tree = render(counts);
      assert.equal(tree.find((node) => node.props.role === "status")?.props.children, "Automation status unavailable");
      assert.ok(!tree.some((node) => node.type === "dd" || node.type === "a"));
    }
  }
});

test("Home hub never adds a second header landmark that repeats the band name", () => {
  const hub = readFileSync(new URL("../src/app/(app)/dashboard/home-hub.tsx", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/app/(app)/dashboard/bandmate-quick-start.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(hub, /<header[\s>]/);
  assert.doesNotMatch(hub, /<h1[\s>]/);
  assert.doesNotMatch(home, /<header[\s>]/);
  assert.match(home, /<h1 className="text-xl font-semibold">Home<\/h1>/);
  assert.equal(home.match(/<BandmateModeToggle /g)?.length, 1);
});

function expandBandmate(tree) {
  if (Array.isArray(tree)) return tree.flatMap(expandBandmate);
  if (!tree || typeof tree !== "object") return tree;
  if (typeof tree.type === "function") return expandBandmate(tree.type(tree.props));
  return { ...tree, props: { ...tree.props, children: expandBandmate(tree.props?.children) } };
}

const bandmateText = (tree) => elements(expandBandmate(tree)).flatMap(({ props }) => [props?.children].flat(Infinity))
  .filter((child) => typeof child === "string" || typeof child === "number")
  .join(" ");

function memoryStorage(initial = []) {
  const values = new Map(initial);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    key: (index) => [...values.keys()][index] ?? null,
    get length() { return values.size; }
  };
}

function loadBandmate(storage = memoryStorage(), extras = {}) {
  return loadWebModule("../src/app/(app)/dashboard/bandmate-quick-start.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/link": { default: "a" },
      "@storyboard/shared": extras.shared ?? { formatRecordedShowTime, showDayHref, stageModeHref },
      "@/components/mobile/command-palette-items": { OPEN_COMMAND_PALETTE_EVENT: "storyboard:open-command-palette" },
      react: {
        useState: (initial) => [initial, () => {}],
        useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
        useEffect: (fn) => { fn(); },
        ...extras.react
      }
    },
    globals: {
      Event,
      Date: extras.Date ?? Date,
      document: extras.document ?? {
        visibilityState: "visible",
        addEventListener() {},
        removeEventListener() {}
      },
      window: extras.window ?? {
        localStorage: storage,
        dispatchEvent() {},
        addEventListener() {},
        removeEventListener() {},
        setTimeout() { return 1; },
        clearTimeout() {},
        setInterval() { return 1; },
        clearInterval() {},
        navigator: { onLine: extras.onLine ?? true }
      },
      navigator: { onLine: extras.onLine ?? true },
      localStorage: storage
    }
  });
}

const chicagoShow = {
  artistId: "band-a",
  eventId: "show-chicago-1",
  title: "Metro Friday",
  startsAt: "2030-06-16T01:30:00.000Z",
  timezone: "America/Chicago",
  venueName: "Metro Chicago",
  loadInAt: "2030-06-16T00:30:00.000Z",
  setlistId: "set-chicago-1",
  setlistName: "Friday set",
  generatedAt: "2030-06-15T12:00:00.000Z",
  productionNotes: "Private door split 80/20",
  travelNotes: "Private van note",
  lyrics: "secret lyric"
};

test("Bandmate mode is a per-operator per-band display preference and never a role", () => {
  const storage = memoryStorage();
  const helpers = loadBandmate(storage);
  assert.equal(helpers.readBandmateMode("op-1", "band-a"), "full");
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  assert.equal(helpers.readBandmateMode("op-1", "band-a"), "bandmate");
  assert.equal(helpers.readBandmateMode("op-1", "band-b"), "full");
  assert.equal(helpers.readBandmateMode("op-2", "band-a"), "full");
  const key = helpers.bandmateModeStorageKey("op-1", "band-a");
  assert.match(key, /op-1/);
  assert.match(key, /band-a/);
  const viewer = helpers.bandmateAuthority({ role: "viewer", canManage: false, isOwner: false });
  helpers.writeBandmateMode("op-1", "band-a", "full");
  const after = helpers.bandmateAuthority({ role: "viewer", canManage: false, isOwner: false });
  assert.deepEqual(after, viewer);
  assert.equal(after.canManage, false);
  assert.equal(after.isOwner, false);
  const manager = helpers.bandmateAuthority({ role: "member", canManage: true, isOwner: false });
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  assert.deepEqual(helpers.bandmateAuthority({ role: "member", canManage: true, isOwner: false }), manager);
});

test("a Tokyo handset still reads a Chicago load-in in the recorded zone and never invents a venue zone", () => {
  const helpers = loadBandmate();
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    const loadIn = helpers.describeBandmateLoadIn(chicagoShow.loadInAt, chicagoShow.timezone);
    assert.equal(loadIn, formatRecordedShowTime(chicagoShow.loadInAt, chicagoShow.timezone));
    assert.match(loadIn, /7:30 PM/);
    assert.match(loadIn, /CDT/);
    assert.doesNotMatch(loadIn, /JST|GMT\+9|Tokyo/);
    const date = helpers.describeBandmateDate(chicagoShow.startsAt, chicagoShow.timezone);
    assert.equal(date, formatRecordedShowTime(chicagoShow.startsAt, chicagoShow.timezone));
    assert.match(date, /Jun 15, 2030/);
    assert.doesNotMatch(date, /Jun 16, 2030/);
    const missingZone = helpers.describeBandmateLoadIn(chicagoShow.loadInAt, null);
    assert.equal(missingZone, formatRecordedShowTime(chicagoShow.loadInAt, null));
    assert.match(missingZone, /UTC/);
    assert.match(missingZone, /timezone not recorded/);
    assert.doesNotMatch(missingZone, /America\/Chicago|Asia\/Tokyo/);
    const invalidZone = helpers.describeBandmateLoadIn(chicagoShow.loadInAt, "Not/A_Zone");
    assert.equal(invalidZone, formatRecordedShowTime(chicagoShow.loadInAt, "Not/A_Zone"));
    assert.match(invalidZone, /recorded timezone is invalid/);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("the real recorded-time formatter covers Chicago DST edges and missing zones", () => {
  const helpers = loadBandmate();
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    const springBefore = helpers.describeBandmateLoadIn("2026-03-08T07:30:00.000Z", "America/Chicago");
    const springAfter = helpers.describeBandmateLoadIn("2026-03-08T08:30:00.000Z", "America/Chicago");
    const fallCdt = helpers.describeBandmateLoadIn("2026-11-01T06:30:00.000Z", "America/Chicago");
    const fallCst = helpers.describeBandmateLoadIn("2026-11-01T07:30:00.000Z", "America/Chicago");
    assert.equal(springBefore, formatRecordedShowTime("2026-03-08T07:30:00.000Z", "America/Chicago"));
    assert.equal(springAfter, formatRecordedShowTime("2026-03-08T08:30:00.000Z", "America/Chicago"));
    assert.equal(fallCdt, formatRecordedShowTime("2026-11-01T06:30:00.000Z", "America/Chicago"));
    assert.equal(fallCst, formatRecordedShowTime("2026-11-01T07:30:00.000Z", "America/Chicago"));
    assert.match(springBefore, /1:30 AM CST/);
    assert.match(springAfter, /3:30 AM CDT/);
    assert.match(fallCdt, /1:30 AM CDT/);
    assert.match(fallCst, /1:30 AM CST/);
    assert.doesNotMatch(`${springBefore} ${springAfter} ${fallCdt} ${fallCst}`, /JST|Tokyo/);
    for (const zone of [null, "", "Not/A_Zone"]) {
      const display = helpers.describeBandmateLoadIn("2026-11-01T06:30:00.000Z", zone);
      assert.equal(display, formatRecordedShowTime("2026-11-01T06:30:00.000Z", zone));
      assert.match(display, /UTC/);
      assert.match(display, zone ? /recorded timezone is invalid/ : /timezone not recorded/);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("missing load-in stays unconfirmed and never copies the show start", () => {
  const helpers = loadBandmate();
  const missing = helpers.describeBandmateLoadIn(null, "America/Chicago");
  assert.equal(missing, "Load-in unconfirmed");
  assert.doesNotMatch(missing, /8:30 PM|Jun 15|CDT/);
  const invalid = helpers.describeBandmateLoadIn("bad-date", "America/Chicago");
  assert.match(invalid, /invalid|unconfirmed/i);
  assert.doesNotMatch(invalid, /8:30/);
});

test("Bandmate gig view puts load-in and setlist first and marks missing values", () => {
  const helpers = loadBandmate();
  const ready = helpers.projectBandmateGig({
    artistId: "band-a",
    state: "ready",
    generatedAt: chicagoShow.generatedAt,
    show: chicagoShow
  }, "band-a");
  assert.equal(ready.fields[0].id, "load-in");
  assert.equal(ready.fields[1].id, "setlist");
  assert.equal(ready.showHref, "/show-day?eventId=show-chicago-1");
  assert.equal(ready.setlistHref, "/setlists/set-chicago-1/stage?from=home");
  const tree = helpers.BandmateGigView({ model: ready, stale: false, offline: false });
  const rendered = bandmateText(tree);
  assert.match(rendered, /Load-in/);
  assert.match(rendered, /Friday set/);
  assert.match(rendered, /Metro Chicago/);
  assert.doesNotMatch(rendered, /Private door split|Private van note|secret lyric|Approve|Send/);
  const loadInIndex = rendered.indexOf("Load-in");
  const setlistIndex = rendered.indexOf("Friday set");
  const venueIndex = rendered.indexOf("Metro Chicago");
  assert.ok(loadInIndex >= 0 && setlistIndex > loadInIndex && venueIndex > setlistIndex);

  const missing = helpers.projectBandmateGig({
    artistId: "band-a",
    state: "ready",
    generatedAt: chicagoShow.generatedAt,
    show: { ...chicagoShow, venueName: null, loadInAt: null, setlistId: null, setlistName: null, timezone: null }
  }, "band-a");
  const missingText = bandmateText(helpers.BandmateGigView({ model: missing, stale: false, offline: false }));
  assert.match(missingText, /Load-in unconfirmed/);
  assert.match(missingText, /Setlist not assigned/);
  assert.match(missingText, /Venue not recorded/);
  assert.match(missingText, /timezone not recorded/);
  assert.equal(missing.setlistHref, null);
  assert.ok(missing.showHref);

  const empty = helpers.projectBandmateGig({ artistId: "band-a", state: "empty", generatedAt: chicagoShow.generatedAt, show: null }, "band-a");
  assert.match(bandmateText(helpers.BandmateGigView({ model: empty, stale: false, offline: false })), /No upcoming show/);
  const failed = helpers.projectBandmateGig({ artistId: "band-a", state: "unavailable", generatedAt: null, show: null }, "band-a");
  const failedText = bandmateText(helpers.BandmateGigView({ model: failed, stale: false, offline: false }));
  assert.match(failedText, /could not be loaded/);
  assert.doesNotMatch(failedText, /No upcoming show/);
  const offlineMissing = bandmateText(helpers.BandmateGigView({ model: failed, stale: true, offline: true }));
  assert.match(offlineMissing, /could not be loaded/);
  assert.doesNotMatch(offlineMissing, /Showing saved show details|This copy may be stale|No upcoming show/);
});

test("Bandmate links stay on authorized in-band records and drop foreign cache", () => {
  const storage = memoryStorage();
  const helpers = loadBandmate(storage);
  assert.equal(helpers.authorizedBandmateShowHref("band-a", "band-a", "show-chicago-1"), "/show-day?eventId=show-chicago-1");
  assert.equal(helpers.authorizedBandmateShowHref("band-a", "band-b", "show-chicago-1"), null);
  assert.equal(helpers.authorizedBandmateShowHref("band-a", "band-a", "../etc"), null);
  assert.equal(helpers.authorizedBandmateSetlistHref("band-a", "band-a", "set-chicago-1"), "/setlists/set-chicago-1/stage?from=home");
  assert.equal(helpers.authorizedBandmateSetlistHref("band-a", "band-b", "set-chicago-1"), null);
  assert.equal(helpers.authorizedBandmateSetlistHref("band-a", "band-a", "javascript:alert(1)"), null);

  helpers.writeBandmateGigCache("op-1", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  helpers.writeBandmateGigCache("op-1", "band-b", {
    artistId: "band-b", state: "ready", generatedAt: chicagoShow.generatedAt,
    show: { ...chicagoShow, artistId: "band-b", eventId: "show-b", setlistId: "set-b", setlistName: "Other band set", venueName: "Foreign Hall" }
  });
  helpers.writeBandmateGigCache("op-2", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  const cached = helpers.readBandmateGigCache("op-1", "band-a");
  assert.equal(cached.show.setlistName, "Friday set");
  assert.equal(cached.show.productionNotes, undefined);
  assert.equal(cached.show.travelNotes, undefined);
  assert.equal(cached.show.lyrics, undefined);
  helpers.clearForeignBandmateGigCaches("op-1", "band-a");
  assert.equal(helpers.readBandmateGigCache("op-1", "band-b"), null);
  assert.equal(helpers.readBandmateGigCache("op-2", "band-a"), null);
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a").show.venueName, "Metro Chicago");
  storage.setItem("storyboard:bandmate-gig:v1:op-1:band-a", JSON.stringify({
    version: 1, operatorId: "op-1", artistId: "band-a",
    snapshot: {
      artistId: "band-b", state: "ready", generatedAt: chicagoShow.generatedAt,
      show: { ...chicagoShow, artistId: "band-b", venueName: "Foreign Hall", setlistName: "Foreign set" }
    }
  }));
  helpers.clearPersistedBandmateGigCopies();
  assert.equal(storage.getItem("storyboard:bandmate-gig:v1:op-1:band-a"), null);
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a").show.venueName, "Metro Chicago");
  const foreign = helpers.projectBandmateGig({
    artistId: "band-b", state: "ready", generatedAt: chicagoShow.generatedAt,
    show: { ...chicagoShow, artistId: "band-b" }
  }, "band-a");
  assert.equal(foreign.state, "unavailable");
  assert.equal(foreign.showHref, null);
  assert.equal(foreign.setlistHref, null);
});

test("stale offline copies stay labeled and Home still uses one selected-band aggregate", () => {
  const helpers = loadBandmate(memoryStorage(), { onLine: false });
  const stale = helpers.projectBandmateGig({
    artistId: "band-a", state: "ready", generatedAt: "2030-06-14T12:00:00.000Z", show: chicagoShow
  }, "band-a");
  const text = bandmateText(helpers.BandmateGigView({ model: stale, stale: true, offline: true }));
  assert.match(text, /You are offline/);
  assert.match(text, /This copy may be stale/);
  assert.match(text, /Metro Chicago/);
  assert.match(text, /Friday set/);
  assert.doesNotMatch(text, /No upcoming show|could not be loaded/);
  const page = readFileSync(new URL("../src/app/(app)/dashboard/page.tsx", import.meta.url), "utf8");
  const gig = readFileSync(new URL("../src/app/(app)/dashboard/bandmate-quick-start.tsx", import.meta.url), "utf8");
  const hub = readFileSync(new URL("../src/app/(app)/dashboard/home-hub.tsx", import.meta.url), "utf8");
  assert.equal(page.match(/serverApiFetch</g)?.length, 1);
  assert.match(page, /\/dashboard\/home/);
  assert.doesNotMatch(page, /\/events\/|\/day-of|\/settlement-sheets|\/advance-packets|\/dashboard\/band-week/);
  assert.doesNotMatch(gig, /\b(?:fetch|apiFetch|serverApiFetch)\b/);
  assert.doesNotMatch(hub, /\b(?:fetch|apiFetch|serverApiFetch)\b/);
  assert.doesNotMatch(hub, /BandmateModeToggle/);
  assert.match(gig, /BandmateModeToggle/);
  assert.match(hub, /AskStoryBoardPanel/);
  assert.match(hub, /data-testid="home-hub"/);
  assert.match(gig, /min-h-11/);
  assert.doesNotMatch(gig, /requireFeature|Pro plan|upgrade to Pro/i);
  const homeApi = readFileSync(new URL("../../api/src/dashboard/dashboard-home.service.ts", import.meta.url), "utf8");
  const bandmateStart = homeApi.indexOf("async function readBandmateShow");
  const afterBandmate = homeApi.slice(bandmateStart + "async function readBandmateShow".length);
  const nextFn = afterBandmate.search(/\nasync function /);
  const bandmateRead = nextFn === -1
    ? homeApi.slice(bandmateStart)
    : homeApi.slice(bandmateStart, bandmateStart + "async function readBandmateShow".length + nextFn);
  assert.match(bandmateRead, /loadInAt: true/);
  assert.match(bandmateRead, /setlistId: true/);
  assert.match(bandmateRead, /status: "confirmed"/);
  assert.match(bandmateRead, /startsAt: \{ gte: now \}/);
  assert.match(bandmateRead, /orderBy: \[\{ startsAt: "asc" \}, \{ id: "asc" \}\]/);
  assert.match(homeApi, /readBandmateShow/);
  assert.match(homeApi, /role === ArtistMembershipRole\.viewer/);
  assert.doesNotMatch(bandmateRead, /productionNotes|travelNotes|hospitalityNotes|lyrics|bandWeek|nextShow/);
  assert.doesNotMatch(bandmateRead, /venue:\s*\{[^}]*timezone/);
  assert.match(page, /bandmateShow/);
  assert.doesNotMatch(page, /loadInAt: next/);
  assert.doesNotMatch(page, /bandWeek && !home\.bandWeek\.nextShow/);
  assert.match(page, /dashboard-viewer-home/);
});

test("Home hub keeps Ask for managers and offers Bandmate mode without changing viewer authority", () => {
  const helpers = loadBandmate();
  for (const role of ["owner", "member", "viewer"]) {
    const permissions = { isOwner: role === "owner", canManage: role !== "viewer" };
    const tree = elements(HomeHub({
      ...permissions, artistId: "a", artistName: "Band A", operatorId: "op-1",
      scorecard: { artistId: "a" }, automation: { artistId: "a" }
    }));
    assert.equal(Boolean(tree.find((node) => node.type === "ask")), permissions.canManage);
    assert.equal(tree.find((node) => node.type === "bandmate-toggle"), undefined);
    assert.equal(tree.find((node) => node.props?.["data-testid"] === "home-hub")?.props["data-testid"], "home-hub");
    assert.equal(tree.find((node) => node.type === "actions").props.canManage, permissions.canManage);
    assert.equal(tree.find((node) => node.type === "actions").props.isOwner, permissions.isOwner);
    const home = helpers.BandmateHome({
      operatorId: "op-1",
      artistId: "a",
      artistName: "Band A",
      snapshot: { artistId: "a", state: "empty", generatedAt: chicagoShow.generatedAt, show: null },
      children: "FULL HOME"
    });
    const toggle = elements(home).find((node) => node.type === helpers.BandmateModeToggle);
    assert.ok(toggle);
    assert.equal(toggle.props.operatorId, "op-1");
    assert.equal(toggle.props.artistId, "a");
    assert.match(bandmateText(home), /FULL HOME/);
  }
});

test("Bandmate Home uses the selected-band in-memory copy when the live snapshot is unavailable", () => {
  const storage = memoryStorage();
  const helpers = loadBandmate(storage, { onLine: false });
  helpers.writeBandmateGigCache("op-1", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  storage.setItem("storyboard:bandmate-gig:v1:op-1:band-a", JSON.stringify({
    version: 1, operatorId: "op-1", artistId: "band-a",
    snapshot: {
      artistId: "band-b", state: "ready", generatedAt: chicagoShow.generatedAt,
      show: { ...chicagoShow, artistId: "band-b", venueName: "Foreign Hall", setlistName: "Foreign set", setlistId: "set-b" }
    }
  }));
  const cachedView = helpers.BandmateHome({
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "unavailable", generatedAt: null, show: null },
    children: "FULL HOME"
  });
  const cachedGig = elements(cachedView).find((node) => node.type === helpers.BandmateGigView);
  assert.ok(cachedGig);
  const rendered = bandmateText(helpers.BandmateGigView(cachedGig.props));
  assert.match(rendered, /Metro Chicago/);
  assert.match(rendered, /Friday set/);
  assert.match(rendered, /You are offline/);
  assert.match(rendered, /This copy may be stale/);
  assert.doesNotMatch(rendered, /FULL HOME|Private door split|No upcoming show|Foreign Hall|Foreign set/);
  helpers.writeBandmateMode("op-1", "band-a", "full");
  const full = helpers.BandmateHome({
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "unavailable", generatedAt: null, show: null },
    children: "FULL HOME"
  });
  assert.match(bandmateText(full), /FULL HOME/);
  assert.equal(elements(full).find((node) => node.type === helpers.BandmateGigView), undefined);
  assert.ok(elements(full).find((node) => node.type === helpers.BandmateModeToggle));
});

test("permission errors hide cached gig details and never treat a denial as offline", () => {
  const storage = memoryStorage();
  const helpers = loadBandmate(storage, { onLine: false });
  helpers.writeBandmateGigCache("op-1", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  const deniedView = helpers.BandmateHome({
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "unavailable", generatedAt: null, show: null },
    permissionDenied: true,
    children: "FULL HOME"
  });
  const deniedGig = elements(deniedView).find((node) => node.type === helpers.BandmateGigView);
  assert.ok(deniedGig);
  const rendered = bandmateText(helpers.BandmateGigView(deniedGig.props));
  assert.match(rendered, /could not be loaded/);
  assert.doesNotMatch(rendered, /Metro Chicago|Friday set|You are offline|FULL HOME|Private door split/);
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a"), null);
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  helpers.writeBandmateGigCache("op-1", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  helpers.clearBandmateGigMemory();
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a"), null);
  helpers.writeBandmateMode("op-1", "band-a", "full");
  const fullDenied = helpers.BandmateHome({
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "unavailable", generatedAt: null, show: null },
    permissionDenied: true,
    children: "FULL HOME"
  });
  assert.match(bandmateText(fullDenied), /FULL HOME/);
  assert.equal(helpers.readBandmateMode("op-1", "band-a"), "full");
});

function listeningWindow(storage, extras = {}) {
  const listeners = new Map();
  const timeouts = extras.timeouts ?? [];
  return {
    localStorage: storage,
    dispatchEvent(event) {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
    },
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter((row) => row !== listener));
    },
    setTimeout(fn) {
      timeouts.push(fn);
      return timeouts.length;
    },
    clearTimeout() {},
    navigator: { onLine: extras.onLine ?? true },
    timeouts
  };
}

function clockDate(clock) {
  function FakeDate(...args) {
    return args.length ? new Date(...args) : new Date(clock.now);
  }
  FakeDate.now = () => clock.now;
  FakeDate.parse = Date.parse;
  FakeDate.UTC = Date.UTC;
  FakeDate.prototype = Date.prototype;
  return FakeDate;
}

test("Bandmate mode keeps a usable in-memory preference when storage is blocked", () => {
  const throwingWindow = {
    get localStorage() { throw new Error("blocked"); },
    dispatchEvent() {},
    addEventListener() {},
    removeEventListener() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    navigator: { onLine: true }
  };
  const blocked = loadBandmate(memoryStorage(), { window: throwingWindow });
  assert.equal(blocked.writeBandmateMode("op-1", "band-a", "bandmate"), false);
  assert.equal(blocked.readBandmateMode("op-1", "band-a"), "bandmate");
  assert.equal(blocked.readBandmateMode("op-1", "band-b"), "full");
  const rejecting = memoryStorage();
  rejecting.setItem = () => { throw new Error("quota"); };
  const writes = loadBandmate(rejecting);
  assert.equal(writes.writeBandmateMode("op-1", "band-a", "bandmate"), false);
  assert.equal(writes.readBandmateMode("op-1", "band-a"), "bandmate");
  const toggle = writes.BandmateModeToggle({ operatorId: "op-1", artistId: "band-a" });
  const button = elements(expandBandmate(toggle)).find((node) => node.props?.["data-testid"] === "bandmate-mode-toggle");
  assert.equal(button.props["aria-pressed"], undefined);
  assert.equal(button.props.children, "Full view");
});

function mountModeToggle(window) {
  let mounted;
  const { BandmateModeToggle } = loadWebModule("../src/app/(app)/dashboard/bandmate-quick-start.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/link": { default: "a" },
      "@storyboard/shared": { formatRecordedShowTime, showDayHref, stageModeHref },
      "@/components/mobile/command-palette-items": { OPEN_COMMAND_PALETTE_EVENT: "storyboard:open-command-palette" },
      react: {
        useState: (initial) => mounted.useState(initial),
        useEffect: (fn) => { fn(); },
        useSyncExternalStore: (_subscribe, snapshot) => snapshot()
      }
    },
    globals: {
      Event,
      Date,
      document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      window
    }
  });
  mounted = mountComponent(BandmateModeToggle);
  return mounted;
}

test("blocked storage reports the failed Bandmate save and keeps the in-memory mode", () => {
  const rejecting = memoryStorage();
  rejecting.setItem = () => { throw new Error("quota"); };
  const windows = [
    {
      get localStorage() { throw new Error("blocked"); },
      dispatchEvent() {},
      addEventListener() {},
      removeEventListener() {},
      setTimeout() { return 1; },
      clearTimeout() {},
      navigator: { onLine: true }
    },
    {
      localStorage: rejecting,
      dispatchEvent() {},
      addEventListener() {},
      removeEventListener() {},
      setTimeout() { return 1; },
      clearTimeout() {},
      navigator: { onLine: true }
    }
  ];
  for (const window of windows) {
    const mounted = mountModeToggle(window);
    const first = mounted.render({ operatorId: "op-1", artistId: "band-a" });
    const button = elements(first).find((node) => node.props?.["data-testid"] === "bandmate-mode-toggle");
    assert.equal(button.props.children, "Bandmate mode");
    button.props.onClick();
    const again = mounted.render({ operatorId: "op-1", artistId: "band-a" });
    const next = elements(again).find((node) => node.props?.["data-testid"] === "bandmate-mode-toggle");
    assert.equal(next.props.children, "Full view");
    assert.equal(next.props["aria-pressed"], undefined);
    assert.match(bandmateText(again), /could not save Bandmate mode/);
  }
});

test("an open gig ages into the stale warning when the clock or a backgrounded tab resumes", () => {
  const generatedAt = "2030-06-15T12:00:00.000Z";
  const clock = { now: Date.parse(generatedAt) + 60_000 };
  const timeouts = [];
  const visibility = [];
  const documentMock = {
    visibilityState: "visible",
    addEventListener(type, listener) {
      if (type === "visibilitychange") visibility.push(listener);
    },
    removeEventListener() {}
  };
  const storage = memoryStorage();
  const helpers = loadBandmate(storage, {
    Date: clockDate(clock),
    document: documentMock,
    window: listeningWindow(storage, { timeouts }),
    react: {
      useSyncExternalStore: (subscribe, snapshot) => {
        subscribe(() => {});
        return snapshot();
      }
    }
  });
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  const props = {
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "ready", generatedAt, show: chicagoShow },
    children: "FULL HOME"
  };
  const fresh = bandmateText(helpers.BandmateHome(props));
  assert.match(fresh, /Metro Chicago/);
  assert.doesNotMatch(fresh, /may be stale|You are offline/);
  assert.ok(timeouts.length > 0);
  clock.now = Date.parse(generatedAt) + 16 * 60_000;
  timeouts.at(-1)();
  const aged = bandmateText(helpers.BandmateHome(props));
  assert.match(aged, /may be stale/);
  assert.match(aged, /Metro Chicago/);
  clock.now = Date.parse(generatedAt) + 60_000;
  const reset = bandmateText(helpers.BandmateHome(props));
  assert.doesNotMatch(reset, /may be stale/);
  clock.now = Date.parse(generatedAt) + 16 * 60_000;
  documentMock.visibilityState = "hidden";
  visibility.at(-1)?.();
  documentMock.visibilityState = "visible";
  visibility.at(-1)?.();
  const resumed = bandmateText(helpers.BandmateHome(props));
  assert.match(resumed, /may be stale/);
  assert.equal(helpers.bandmateSnapshotIsStale(generatedAt, Date.parse(generatedAt) + 60_000), false);
  assert.equal(helpers.bandmateSnapshotIsStale(generatedAt, Date.parse(generatedAt) + 16 * 60_000), true);
});

test("toggling Bandmate mode leaves owner, member and viewer authority unchanged", () => {
  const helpers = loadBandmate();
  for (const role of ["owner", "member", "viewer"]) {
    const access = { role, canManage: role !== "viewer", isOwner: role === "owner" };
    const before = helpers.bandmateAuthority(access);
    helpers.writeBandmateMode("op-1", "band-a", "bandmate");
    assert.deepEqual(helpers.bandmateAuthority(access), before);
    helpers.writeBandmateMode("op-1", "band-a", "full");
    assert.deepEqual(helpers.bandmateAuthority(access), before);
    assert.equal(before.role, role);
  }
});

test("Bandmate Home puts the gig above full-view management chrome", () => {
  const helpers = loadBandmate();
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  const view = helpers.BandmateHome({
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow },
    children: "FULL HOME SCORECARD AUTOMATION ASK"
  });
  const rendered = bandmateText(view);
  assert.match(rendered, /Load-in/);
  assert.match(rendered, /Friday set/);
  assert.doesNotMatch(rendered, /FULL HOME SCORECARD AUTOMATION ASK/);
  const source = readFileSync(new URL("../src/app/(app)/dashboard/bandmate-quick-start.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /aria-pressed/);
  const page = readFileSync(new URL("../src/app/(app)/dashboard/page.tsx", import.meta.url), "utf8");
  assert.match(page, /<BandmateHome[\s\S]*\{hub\}/);
});

test("scope loss clears leftover gig copies and keeps the presentation preference", () => {
  const storage = memoryStorage([
    ["storyboard:bandmate-mode:v1:op-1:band-a", "bandmate"],
    ["storyboard:bandmate-gig:v1:op-1:band-a", "{\"venue\":\"Metro Chicago\"}"]
  ]);
  const helpers = loadBandmate(storage);
  helpers.writeBandmateGigCache("op-1", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  helpers.clearBandmateGigMemory();
  helpers.clearPersistedBandmateGigCopies();
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a"), null);
  assert.equal(storage.getItem("storyboard:bandmate-gig:v1:op-1:band-a"), null);
  assert.equal(storage.getItem("storyboard:bandmate-mode:v1:op-1:band-a"), "bandmate");
  const offline = readFileSync(new URL("../src/lib/offline-show.ts", import.meta.url), "utf8");
  assert.match(offline, /storyboard:bandmate-gig:/);
});

test("an unavailable live snapshot cannot paint a leftover foreign gig cache", () => {
  const storage = memoryStorage();
  const helpers = loadBandmate(storage, { onLine: false });
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  storage.setItem("storyboard:bandmate-gig:v1:op-1:band-a", JSON.stringify({
    version: 1, operatorId: "op-1", artistId: "band-a",
    snapshot: {
      artistId: "band-b", state: "ready", generatedAt: chicagoShow.generatedAt,
      show: {
        ...chicagoShow, artistId: "band-b", eventId: "show-b", venueName: "Foreign Hall",
        setlistId: "set-b", setlistName: "Foreign set"
      }
    }
  }));
  const view = helpers.BandmateHome({
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "unavailable", generatedAt: null, show: null },
    children: "FULL HOME"
  });
  const rendered = bandmateText(view);
  assert.match(rendered, /could not be loaded/);
  assert.doesNotMatch(rendered, /Foreign Hall|Foreign set|show-b|set-b|Metro Chicago|Friday set/);
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a"), null);
});

test("permission denial drops leftover gig copies and keeps the presentation preference", () => {
  const storage = memoryStorage([
    ["storyboard:bandmate-mode:v1:op-1:band-a", "bandmate"]
  ]);
  const helpers = loadBandmate(storage);
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  helpers.writeBandmateGigCache("op-1", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  storage.setItem("storyboard:bandmate-gig:v1:op-1:band-a", JSON.stringify({ venue: "Metro Chicago" }));
  helpers.BandmateHome({
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "unavailable", generatedAt: null, show: null },
    permissionDenied: true,
    children: "FULL HOME"
  });
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a"), null);
  assert.equal(storage.getItem("storyboard:bandmate-gig:v1:op-1:band-a"), null);
  assert.equal(helpers.readBandmateMode("op-1", "band-a"), "bandmate");
});

test("logout and scope-loss events drop in-memory gig copies", () => {
  const storage = memoryStorage([
    ["storyboard:bandmate-mode:v1:op-1:band-a", "bandmate"]
  ]);
  const window = listeningWindow(storage);
  const helpers = loadBandmate(storage, { window });
  helpers.writeBandmateGigCache("op-1", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a").show.venueName, "Metro Chicago");
  window.dispatchEvent(new Event("storyboard-bandmate-gig-clear"));
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a"), null);
  assert.equal(helpers.readBandmateMode("op-1", "band-a"), "bandmate");
});

test("the Bandmate clock publishes stable stale flags across renders", () => {
  const source = readFileSync(new URL("../src/app/(app)/dashboard/bandmate-quick-start.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /useSyncExternalStore\(subscribeClock,\s*\(\) => Date\.now/);
  const { bandmateSnapshotIsStale } = loadBandmate(memoryStorage(), { onLine: true });
  const t = "2030-01-01T00:00:00Z";
  for (const delta of [1, 2, 10, 50]) {
    assert.equal(bandmateSnapshotIsStale(t, Date.parse(t) + delta), false);
  }
});

test("offline Bandmate Home without a saved copy does not claim saved show details", () => {
  const helpers = loadBandmate(memoryStorage(), { onLine: false });
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  const view = helpers.BandmateHome({
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "unavailable", generatedAt: null, show: null },
    children: "FULL HOME"
  });
  const rendered = bandmateText(view);
  assert.match(rendered, /could not be loaded/);
  assert.doesNotMatch(rendered, /Showing saved show details|This copy may be stale|Metro Chicago|Friday set|FULL HOME/);
});

function mountBandmateHome(window) {
  let mounted;
  const loaded = loadWebModule("../src/app/(app)/dashboard/bandmate-quick-start.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/link": { default: "a" },
      "@storyboard/shared": { formatRecordedShowTime, showDayHref, stageModeHref },
      "@/components/mobile/command-palette-items": { OPEN_COMMAND_PALETTE_EVENT: "storyboard:open-command-palette" },
      react: {
        useState: (initial) => mounted.useState(initial),
        useEffect: (fn) => { fn(); },
        useSyncExternalStore: (_subscribe, snapshot) => snapshot()
      }
    },
    globals: {
      Event,
      Date,
      document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      window
    }
  });
  mounted = mountComponent(loaded.BandmateHome);
  return { mounted, loaded };
}

test("blocked storage keeps one Home toggle mounted and reports the failed save after the mode switch", () => {
  const rejecting = memoryStorage();
  rejecting.setItem = () => { throw new Error("quota"); };
  const window = {
    localStorage: rejecting,
    dispatchEvent() {},
    addEventListener() {},
    removeEventListener() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    navigator: { onLine: true }
  };
  const { mounted, loaded } = mountBandmateHome(window);
  const props = {
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow },
    children: "FULL HOME"
  };
  const first = mounted.render(props);
  const button = elements(expandBandmate(first)).find((node) => node.props?.["data-testid"] === "bandmate-mode-toggle");
  assert.equal(button.props.children, "Bandmate mode");
  button.props.onClick();
  const again = expandBandmate(mounted.render(props));
  const next = elements(expandBandmate(again)).find((node) => node.props?.["data-testid"] === "bandmate-mode-toggle");
  assert.equal(next.props.children, "Full view");
  assert.match(bandmateText(again), /could not save Bandmate mode/);
  assert.match(bandmateText(again), /Metro Chicago/);
  assert.doesNotMatch(bandmateText(again), /FULL HOME/);
  assert.equal(loaded.readBandmateMode("op-1", "band-a"), "bandmate");
});

test("cross-tab sign-out hides gig details that arrived as props", () => {
  const storage = memoryStorage([
    ["bandduder:offline-scope", "op-1:band-a"],
    ["storyboard:bandmate-mode:v1:op-1:band-a", "bandmate"]
  ]);
  const window = listeningWindow(storage);
  const helpers = loadBandmate(storage, { window });
  helpers.writeBandmateMode("op-1", "band-a", "bandmate");
  helpers.writeBandmateGigCache("op-1", "band-a", {
    artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow
  });
  const props = {
    operatorId: "op-1",
    artistId: "band-a",
    artistName: "Band A",
    snapshot: { artistId: "band-a", state: "ready", generatedAt: chicagoShow.generatedAt, show: chicagoShow },
    children: "FULL HOME Metro Chicago"
  };
  assert.match(bandmateText(helpers.BandmateHome(props)), /Metro Chicago/);
  window.dispatchEvent({ type: "storage", key: "storyboard:bandmate-mode:v1:op-1:band-a", newValue: "full" });
  assert.match(bandmateText(helpers.BandmateHome(props)), /Metro Chicago/);
  window.dispatchEvent({ type: "storage", key: "bandduder:offline-scope", newValue: null });
  const hidden = bandmateText(helpers.BandmateHome(props));
  assert.match(hidden, /could not be loaded/);
  assert.doesNotMatch(hidden, /Metro Chicago|Friday set|FULL HOME|Showing saved show details/);
  assert.equal(helpers.readBandmateGigCache("op-1", "band-a"), null);
  helpers.writeBandmateMode("op-1", "band-a", "full");
  const fullHidden = bandmateText(helpers.BandmateHome(props));
  window.dispatchEvent({ type: "storage", key: "bandduder:offline-scope", newValue: "op-1:band-b" });
  assert.doesNotMatch(bandmateText(helpers.BandmateHome(props)), /Metro Chicago|FULL HOME/);
  window.dispatchEvent({ type: "storage", key: "bandduder:offline-scope", newValue: "op-1:band-a" });
  assert.match(bandmateText(helpers.BandmateHome(props)), /FULL HOME/);
  window.dispatchEvent({ type: "storage", key: "storyboard:bandmate-gig:v1:op-1:band-a", newValue: null });
  assert.match(bandmateText(helpers.BandmateHome(props)), /FULL HOME/);
  assert.doesNotMatch(fullHidden, /Metro Chicago|Friday set|FULL HOME/);
});
