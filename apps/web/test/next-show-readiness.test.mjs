import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const model = loadWebModule("../src/app/(app)/dashboard/next-show-readiness-model.ts");
const { NextShowReadiness } = loadWebModule("../src/app/(app)/dashboard/next-show-readiness.tsx", {
  imports: { "next/link": { default: "a" } }
});
const {
  READINESS_UNKNOWN,
  buildNextShowReadiness,
  pickNextShowForReadiness,
  settledData
} = model;

const now = new Date("2026-06-01T15:00:00.000Z");
const show = {
  id: "show 1",
  artistId: "band-a",
  title: "Friday headline",
  startsAt: "2026-06-12T02:00:00.000Z",
  status: "confirmed"
};

function song(title, lyrics, lyricsUrl, extra = {}) {
  return { id: title, title, lyrics, lyricsUrl, active: true, artistId: "band-a", ...extra };
}

function eventWith(setlist) {
  return {
    id: "show 1",
    artistId: "band-a",
    setlistId: setlist?.id ?? null,
    setlist,
    contact: { email: "buyer@example.com", phone: "555-0100" }
  };
}

function setlist(items, id = "set 1") {
  return { id, artistId: "band-a", name: "Friday set", items };
}

function deal(status, extra = {}) {
  return {
    id: `deal-${status}`,
    artistId: "band-a",
    status,
    eventId: "show 1",
    title: "Secret offer",
    buyerEmail: "pat@example.com",
    buyerName: "Pat Example",
    offerAmountMinor: 150000,
    ...extra
  };
}

function pill(result, id) {
  const item = result.pills.find((entry) => entry.id === id);
  return {
    id: item.id,
    label: item.label,
    ariaLabel: item.ariaLabel,
    tone: item.tone,
    href: item.href ?? null
  };
}

function render(result) {
  return elements(NextShowReadiness({ model: result }));
}

test("the next confirmed show wins over an earlier hold, and other bands stay out", () => {
  const hold = { ...show, id: "hold-1", status: "hold", startsAt: "2026-06-02T02:00:00.000Z" };
  const later = { ...show, id: "later", startsAt: "2026-07-01T02:00:00.000Z" };
  const other = { ...show, id: "other", artistId: "band-b" };
  const past = { ...show, id: "past", startsAt: "2026-05-01T02:00:00.000Z" };
  const picked = pickNextShowForReadiness([hold, later, other, past], "band-a", now);
  assert.equal(picked.id, "later");
  assert.equal(pickNextShowForReadiness([hold, other], "band-a", now).id, "hold-1");
  assert.equal(pickNextShowForReadiness([{ ...show, status: "cancelled" }], "band-a", now), null);
  assert.equal(pickNextShowForReadiness([show], null, now), null);
  assert.equal(pickNextShowForReadiness([show], "band-b", now), null);

  const live = { ...show, id: "live", startsAt: "2026-06-01T14:00:00.000Z" };
  const ended = { ...show, id: "ended", startsAt: "2026-06-01T12:00:00.000Z" };
  const stillOn = { ...show, id: "still-on", startsAt: "2026-06-01T10:00:00.000Z", endsAt: "2026-06-01T18:00:00.000Z" };
  const curfew = { ...show, id: "curfew", status: "hold", startsAt: "2026-06-01T12:00:00.000Z", curfewAt: "2026-06-01T20:00:00.000Z" };
  const earlyCurfew = { ...show, id: "early-curfew", startsAt: "2026-06-01T12:00:00.000Z", curfewAt: "2026-06-01T11:00:00.000Z" };
  const endedEarly = { ...show, id: "ended-early", startsAt: "2026-06-01T10:00:00.000Z", endsAt: "2026-06-01T12:00:00.000Z", curfewAt: "2026-06-01T22:00:00.000Z" };
  assert.equal(pickNextShowForReadiness([live, later], "band-a", now).id, "live");
  assert.equal(pickNextShowForReadiness([ended], "band-a", now), null);
  assert.equal(pickNextShowForReadiness([stillOn, hold], "band-a", now).id, "still-on");
  assert.equal(pickNextShowForReadiness([curfew], "band-a", now).id, "curfew");
  assert.equal(pickNextShowForReadiness([earlyCurfew], "band-a", now), null);
  assert.equal(pickNextShowForReadiness([endedEarly], "band-a", now), null);
});

test("a settled rejection is null and a fulfilled read is kept", () => {
  assert.equal(settledData({ status: "rejected", reason: new Error("down") }), null);
  assert.deepEqual(settledData({ status: "fulfilled", value: [] }), []);
  assert.equal(settledData({ status: "fulfilled", value: null }), null);
});

test("happy path pills count setlist songs, https lyric docs, and an accepted deal", () => {
  const result = buildNextShowReadiness({
    show,
    event: eventWith(setlist([
      { id: "i1", itemType: "song", song: song("House", "Count in", null) },
      { id: "i2", itemType: "break", label: "Retune", song: null },
      { id: "i3", itemType: "song", song: song("Open", "", "https://docs.example.test/lyrics") },
      { id: "i4", itemType: "note", label: "Talk", song: null }
    ])),
    songs: [song("Library gap", null, null)],
    deals: [deal("draft"), deal("accepted"), deal("cancelled")]
  });
  assert.equal(result.title, "Friday headline");
  assert.equal(result.setlistId, "set 1");
  assert.equal(result.showDayHref, "/show-day?eventId=show%201");
  assert.equal(result.stageHref, "/setlists/set%201/stage");
  assert.deepEqual(pill(result, "setlist"), {
    id: "setlist", label: "2 songs", ariaLabel: "Setlist, 2 songs", tone: "ready", href: null
  });
  assert.deepEqual(pill(result, "lyrics"), {
    id: "lyrics", label: "Lyrics ready", ariaLabel: "Lyrics ready", tone: "ready", href: null
  });
  assert.deepEqual(pill(result, "deal"), {
    id: "deal", label: "Deal confirmed", ariaLabel: "Deal confirmed", tone: "ready", href: null
  });
  const blob = JSON.stringify(result);
  assert.equal(blob.includes("pat@example.com"), false);
  assert.equal(blob.includes("buyer@example.com"), false);
  assert.equal(blob.includes("555-0100"), false);
  assert.equal(blob.includes("150000"), false);
  assert.equal(blob.includes("Count in"), false);

  const view = render(result);
  assert.equal(view.some((node) => node.type === "section" && String(node.props?.className).includes("sticky")), false);
  const row = view.find((node) => node.props?.className?.includes("flex-wrap") && node.props.children?.length === 3);
  assert.ok(row, "pills wrap");
  for (const id of ["setlist", "lyrics", "deal"]) {
    const node = view.find((item) => item.props?.["data-testid"] === `next-show-readiness-${id}`);
    assert.equal(node.props["aria-label"], pill(result, id).ariaLabel);
    assert.match(node.props.className, /min-h-\[44px\]/);
    assert.equal(node.props["data-tone"], "ready");
  }
  const showDay = view.find((node) => node.props?.["data-testid"] === "next-show-readiness-show-day");
  const stage = view.find((node) => node.props?.["data-testid"] === "next-show-readiness-stage");
  assert.equal(showDay.props.href, "/show-day?eventId=show%201");
  assert.equal(stage.props.href, "/setlists/set%201/stage");
  assert.match(showDay.props.className, /min-h-\[44px\]/);
  assert.match(stage.props.className, /min-h-\[44px\]/);
  assert.match(view.find((node) => node.props?.["data-testid"] === "next-show-readiness").props.className, /flex-wrap|min-w-0/);
  const actions = view.filter((node) => String(node.props?.className).includes("flex-wrap"));
  assert.ok(actions.length >= 2);
});

test("failed reads render an en dash and omit Stage Mode", () => {
  const result = buildNextShowReadiness({
    show,
    event: null,
    songs: null,
    deals: null
  });
  assert.equal(result.stageHref, null);
  for (const id of ["setlist", "lyrics", "deal"]) {
    const item = pill(result, id);
    assert.equal(item.label, READINESS_UNKNOWN);
    assert.equal(item.tone, "unknown");
    assert.equal(item.href, null);
  }
  assert.equal(pill(result, "setlist").ariaLabel, "Setlist status unavailable");
  assert.equal(pill(result, "lyrics").ariaLabel, "Lyrics status unavailable");
  assert.equal(pill(result, "deal").ariaLabel, "Deal status unavailable");

  const view = render(result);
  assert.equal(view.some((node) => node.props?.["data-testid"] === "next-show-readiness-stage"), false);
  const setlist = view.find((node) => node.props?.["data-testid"] === "next-show-readiness-setlist");
  assert.equal(setlist.props.children, READINESS_UNKNOWN);
  assert.equal(setlist.props["aria-label"], "Setlist status unavailable");
  const showDay = view.find((node) => node.props?.["data-testid"] === "next-show-readiness-show-day");
  assert.match(showDay.props.className, /min-h-\[44px\]/);
});

test("cancelled and declined deals are not confirmed, and a missing setlist falls back to active songs", () => {
  const library = [
    song("covered", "Verse", null),
    song("doc", "", "  https://docs.example.test/lyrics  "),
    song("http", "  ", "http://docs.example.test/lyrics"),
    song("secret-url", null, "https://user:secret@docs.example.test/lyrics"),
    song("blank", null, null),
    song("inactive", null, null, { active: false }),
    song("other-band", null, null, { artistId: "band-b" })
  ];
  const noSet = buildNextShowReadiness({
    show,
    event: eventWith(null),
    songs: library,
    deals: [deal("cancelled"), deal("declined"), deal("Declined")]
  });
  assert.equal(noSet.stageHref, null);
  assert.equal(pill(noSet, "setlist").label, "No setlist");
  assert.equal(pill(noSet, "setlist").tone, "attention");
  assert.equal(pill(noSet, "lyrics").label, "3 missing lyrics");
  assert.equal(pill(noSet, "lyrics").href, "/operations?tab=music");
  assert.equal(pill(noSet, "lyrics").tone, "attention");
  assert.equal(pill(noSet, "deal").label, "No active deal");
  assert.equal(pill(noSet, "deal").tone, "attention");
  assert.equal(JSON.stringify(noSet).includes("secret@"), false);

  const view = render(noSet);
  assert.equal(view.some((node) => node.props?.["data-testid"] === "next-show-readiness-stage"), false);
  const lyrics = view.find((node) => node.props?.["data-testid"] === "next-show-readiness-lyrics");
  assert.equal(lyrics.type, "a");
  assert.equal(lyrics.props.href, "/operations?tab=music");
  assert.equal(lyrics.props.children, "3 missing lyrics");
  assert.match(lyrics.props.className, /min-h-\[44px\]/);
  assert.equal(view.find((node) => node.props?.["data-testid"] === "next-show-readiness-deal").props.children, "No active deal");
});

test("open deals stay amber, an empty attached setlist still links to Stage Mode, and a mismatched event fails closed", () => {
  for (const [status, label] of [
    ["draft", "Deal draft"],
    ["proposed", "Deal proposed"],
    ["negotiating", "Deal negotiating"],
    ["pending", "Deal pending"],
    ["completed", "Deal confirmed"]
  ]) {
    const result = buildNextShowReadiness({
      show,
      event: eventWith(setlist([])),
      songs: [song("ready", "Verse", null)],
      deals: [deal("cancelled"), deal(status)]
    });
    assert.equal(pill(result, "deal").label, label, status);
    assert.equal(pill(result, "deal").tone, status === "completed" ? "ready" : "attention");
  }

  const empty = buildNextShowReadiness({
    show,
    event: eventWith(setlist([])),
    songs: [song("gap", null, null)],
    deals: []
  });
  assert.equal(pill(empty, "setlist").label, "0 songs");
  assert.equal(pill(empty, "setlist").tone, "attention");
  assert.equal(pill(empty, "lyrics").label, "1 missing lyrics");
  assert.equal(empty.stageHref, "/setlists/set%201/stage");
  assert.equal(pill(empty, "deal").label, "No active deal");

  const foreign = buildNextShowReadiness({
    show,
    event: { id: "other-show", artistId: "band-b", setlistId: "set 9", setlist: setlist([{ itemType: "song", song: song("x", "y", null) }], "set 9") },
    songs: [song("gap", null, null)],
    deals: [deal("accepted", { eventId: "other-show" })]
  });
  assert.equal(pill(foreign, "setlist").label, READINESS_UNKNOWN);
  assert.equal(pill(foreign, "lyrics").label, READINESS_UNKNOWN);
  assert.equal(foreign.stageHref, null);
  assert.equal(pill(foreign, "deal").label, "No active deal");

  const unreadable = buildNextShowReadiness({
    show,
    event: { id: "show 1", artistId: "band-a", setlistId: "set 1", setlist: null },
    songs: [song("gap", null, null)],
    deals: "not-a-list"
  });
  assert.equal(pill(unreadable, "setlist").ariaLabel, "Setlist status unavailable");
  assert.equal(pill(unreadable, "lyrics").label, READINESS_UNKNOWN);
  assert.equal(pill(unreadable, "deal").label, READINESS_UNKNOWN);
  assert.equal(unreadable.stageHref, "/setlists/set%201/stage");

  const httpOnSet = buildNextShowReadiness({
    show,
    event: eventWith(setlist([
      { itemType: "song", song: song("Unsafe", "  ", "http://docs.example.test/lyrics") },
      { itemType: "song", song: song("Safe", null, "https://docs.example.test/ok") }
    ])),
    songs: null,
    deals: [deal("canceled")]
  });
  assert.equal(pill(httpOnSet, "setlist").label, "2 songs");
  assert.equal(pill(httpOnSet, "lyrics").label, "1 missing lyrics");
  assert.equal(pill(httpOnSet, "deal").label, "No active deal");
});

test("the dashboard reads the show, songs, and deals independently and keeps Show Day on eventId", () => {
  const page = readFileSync(new URL("../src/app/(app)/dashboard/page.tsx", import.meta.url), "utf8");
  const showDay = readFileSync(new URL("../src/app/(app)/show-day/page.tsx", import.meta.url), "utf8");
  const strip = readFileSync(new URL("../src/app/(app)/dashboard/next-show-readiness.tsx", import.meta.url), "utf8");
  assert.match(page, /Promise\.allSettled\(\[/);
  assert.match(page, /\/events\/\$\{encodeURIComponent\(show\.id\)\}/);
  assert.match(page, /serverApiFetch<unknown>\("\/songs"/);
  assert.match(page, /serverApiFetch<unknown>\("\/events"/);
  assert.match(page, /inProgressReadinessShows\(/);
  assert.match(page, /serverApiFetch<unknown>\("\/deals"/);
  assert.match(page, /settledData\(eventResult\)/);
  assert.match(page, /settledData\(songsResult\)/);
  assert.match(page, /settledData\(dealsResult\)/);
  assert.match(page, /let readiness: NextShowReadinessModel \| null = null/);
  assert.equal(page.includes("position: sticky"), false);
  assert.equal(strip.includes("sticky"), false);
  assert.match(strip, /flex-wrap/);
  assert.match(strip, /min-h-\[44px\]/);
  assert.match(showDay, /showDayEventQuery\(query\?\.eventId\)/);
  assert.match(showDay, /showDayEventQuery\(query\?\.event\)/);
  assert.match(showDay, /data-testid="show-day-empty"/);
  assert.match(showDay, /href="\/operations\?tab=events#ops-add-event">Add a show/);
  assert.match(showDay, /href="\/booking">Open Booking/);
  assert.match(strip, /href="\/operations\?tab=events#ops-add-event"/);
  assert.match(strip, />Add a show</);
});
