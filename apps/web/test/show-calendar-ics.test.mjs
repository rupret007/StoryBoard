import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { buildShowCalendarIcs, buildVenueDirectionsUrl, showCalendarFilename } = loadWebModule("../src/lib/show-calendar-ics.ts");

const NOW = new Date("2026-12-01T18:00:00.000Z");
const START = "2026-12-13T01:00:00.000Z";

function unfold(ics) {
  return ics.replace(/\r\n[ \t]/g, "");
}

function assertCalendarShape(ics) {
  assert.equal(typeof ics, "string");
  assert.equal(ics.endsWith("\r\n"), true);
  assert.equal(ics.replace(/\r\n/g, "").includes("\n"), false);
  assert.equal(ics.replace(/\r\n/g, "").includes("\r"), false);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const lines = ics.split("\r\n").filter((line) => line.length > 0);
  for (const line of lines) {
    const bytes = new TextEncoder().encode(line);
    assert.ok(bytes.length <= 75, `${bytes.length} octets in ${line.slice(0, 48)}`);
    decoder.decode(bytes);
  }
  assert.equal(lines.filter((line) => line === "BEGIN:VCALENDAR").length, 1);
  assert.equal(lines.filter((line) => line === "BEGIN:VEVENT").length, 1);
  assert.equal(lines.filter((line) => line === "END:VEVENT").length, 1);
  assert.equal(lines.filter((line) => line === "END:VCALENDAR").length, 1);
  assert.equal(lines.some((line) => line.startsWith("ATTENDEE")), false);
  assert.equal(lines.some((line) => line.startsWith("ORGANIZER")), false);
  return lines;
}

test("a show downloads as one UTC VEVENT with a deterministic stamp and Chicago schedule", () => {
  const ics = buildShowCalendarIcs({
    id: "show-1",
    title: "Trees",
    bandName: "Rad Dad",
    startsAt: START,
    timezone: "America/Chicago",
    loadInAt: "2026-12-12T22:00:00.000Z",
    doorsAt: "2026-12-12T23:30:00.000Z",
    setAt: START,
    curfewAt: "2026-12-13T04:00:00.000Z",
    stagePath: "/setlists/set-1/stage",
    appOrigin: "https://storyboard.example",
    venueName: "Trees",
    address: "2709 Elm St",
    city: "Dallas",
    state: "TX"
  }, NOW);
  assertCalendarShape(ics);
  const text = unfold(ics);
  assert.match(text, /UID:storyboard-event-show-1@storyboard\.local/);
  assert.match(text, /DTSTAMP:20261201T180000Z/);
  assert.match(text, /DTSTART:20261213T010000Z/);
  assert.match(text, /DTEND:20261213T040000Z/);
  assert.match(text, /SUMMARY:Rad Dad: Trees/);
  assert.match(text, /LOCATION:Trees\\, 2709 Elm St\\, Dallas\\, TX/);
  assert.match(text, /Times are in America\/Chicago\./);
  assert.match(text, /Load-in: Sat\\, Dec 12\\, 4:00 PM/);
  assert.match(text, /Doors: Sat\\, Dec 12\\, 5:30 PM/);
  assert.match(text, /Set: Sat\\, Dec 12\\, 7:00 PM/);
  assert.match(text, /Curfew: Sat\\, Dec 12\\, 10:00 PM/);
  assert.match(text, /Stage mode: https:\/\/storyboard\.example\/setlists\/set-1\/stage/);
  assert.equal(text.includes("mailto:"), false);
  assert.equal(text.includes("ATTENDEE"), false);
  assert.equal(text.includes("1:00 AM"), false);
});

test("calendar text escapes RFC 5545 characters and drops control characters that could forge properties", () => {
  const ics = buildShowCalendarIcs({
    id: "show/1\r\nATTENDEE:mailto:injected@example.test",
    title: "A\\B;C,D\r\nBEGIN:VEVENT\r\nATTENDEE:mailto:injected@example.test",
    bandName: "Rad, Dad\u0085",
    startsAt: START,
    venueName: "Hall\r\nBEGIN:VEVENT",
    address: "1 Main\nStreet",
    city: "Dallas\u0000",
    state: "TX"
  }, NOW);
  const lines = assertCalendarShape(ics);
  const text = unfold(ics);
  assert.match(text, /UID:storyboard-event-show1ATTENDEEmailtoinjectedexample\.test@storyboard\.local/);
  assert.match(text, /SUMMARY:Rad\\, Dad: A\\\\B\\;C\\,D BEGIN:VEVENT ATTENDEE:mailto:injected@example\.test/);
  assert.match(text, /LOCATION:Hall BEGIN:VEVENT\\, 1 Main Street\\, Dallas\\, TX/);
  assert.equal(text.includes("\u0085"), false);
  assert.equal(text.includes("\u0000"), false);
  assert.equal(lines.filter((line) => line === "BEGIN:VEVENT").length, 1);
  assert.equal(lines.some((line) => line.startsWith("ATTENDEE")), false);
});

test("long UTF-8 values fold at 75 octets without splitting a character", () => {
  const boundary = `${"a".repeat(66)}é`;
  const folded = buildShowCalendarIcs({ id: "show-1", title: boundary, startsAt: START }, NOW);
  assertCalendarShape(folded);
  const lines = folded.split("\r\n");
  const summaryAt = lines.findIndex((line) => line.startsWith("SUMMARY:"));
  assert.equal(lines[summaryAt].includes("é"), false);
  assert.equal(lines[summaryAt + 1].startsWith(" "), true);
  assert.equal(lines[summaryAt + 1].includes("é"), true);
  assert.equal(unfold(folded).includes(`SUMMARY:${boundary}`), true);

  const emoji = "🎸".repeat(30);
  const wide = buildShowCalendarIcs({ id: "show-1", title: emoji, bandName: "Rad Dad", startsAt: START }, NOW);
  assertCalendarShape(wide);
  assert.equal(unfold(wide).includes(emoji), true);
  assert.equal((unfold(wide).match(/🎸/g) ?? []).length, 30);
});

test("DTEND follows the recorded end, then a later curfew, then two hours", () => {
  const base = { id: "show-1", title: "Trees", startsAt: START };
  const ended = unfold(buildShowCalendarIcs({ ...base, endsAt: "2026-12-13T03:00:00.000Z", curfewAt: "2026-12-13T06:00:00.000Z" }, NOW));
  assert.match(ended, /DTEND:20261213T030000Z/);

  const curfew = unfold(buildShowCalendarIcs({ ...base, curfewAt: "2026-12-13T05:30:00.000Z" }, NOW));
  assert.match(curfew, /DTEND:20261213T053000Z/);

  const earlyCurfew = unfold(buildShowCalendarIcs({ ...base, curfewAt: "2026-12-12T22:00:00.000Z" }, NOW));
  assert.match(earlyCurfew, /DTEND:20261213T030000Z/);

  const open = unfold(buildShowCalendarIcs(base, NOW));
  assert.match(open, /DTEND:20261213T030000Z/);

  const sameInstant = unfold(buildShowCalendarIcs({ ...base, endsAt: START }, NOW));
  assert.match(sameInstant, /DTEND:20261213T010000Z/);

  const earlyEndIcs = buildShowCalendarIcs({ ...base, endsAt: "2026-12-13T00:00:00.000Z" }, NOW);
  assertCalendarShape(earlyEndIcs);
  const earlyEnd = unfold(earlyEndIcs);
  assert.match(earlyEnd, /DTEND:20261213T030000Z/);
  assert.equal(earlyEnd.includes("DTEND:20261213T000000Z"), false);
  for (const line of earlyEndIcs.split("\r\n").filter((line) => line.length > 0)) {
    assert.ok(new TextEncoder().encode(line).length <= 75, `${line.slice(0, 48)} is longer than 75 octets`);
  }

  const earlyEndWithCurfew = unfold(buildShowCalendarIcs({
    ...base,
    endsAt: "2026-12-13T00:00:00.000Z",
    curfewAt: "2026-12-13T05:00:00.000Z"
  }, NOW));
  assert.match(earlyEndWithCurfew, /DTEND:20261213T050000Z/);

  assert.equal(buildShowCalendarIcs({ ...base, startsAt: null }, NOW), null);
  assert.equal(buildShowCalendarIcs({ ...base, startsAt: "not-a-date" }, NOW), null);
  assert.equal(buildShowCalendarIcs({ ...base, startsAt: "" }, NOW), null);
});

test("a missing or invalid zone still formats the schedule in America/Chicago", () => {
  for (const timezone of [null, "", "Not/AZone"]) {
    const text = unfold(buildShowCalendarIcs({
      id: "show-1",
      title: "Trees",
      startsAt: START,
      timezone,
      setAt: START
    }, NOW));
    assert.match(text, /Times are in America\/Chicago\./);
    assert.match(text, /Set: Sat\\, Dec 12\\, 7:00 PM/);
    assert.equal(text.includes("Dec 13"), false);
    assert.equal(text.includes("1:00 AM"), false);
  }
  const utc = unfold(buildShowCalendarIcs({
    id: "show-1",
    title: "Trees",
    startsAt: START,
    timezone: "UTC",
    setAt: START
  }, NOW));
  assert.match(utc, /Times are in UTC\./);
  assert.match(utc, /Set: Sun\\, Dec 13\\, 1:00 AM/);
});

test("the stage link stays on this app and rejects protocol-relative paths", () => {
  const same = unfold(buildShowCalendarIcs({
    id: "show-1",
    title: "Trees",
    startsAt: START,
    stagePath: "/setlists/set-1/stage",
    appOrigin: "https://storyboard.example"
  }, NOW));
  assert.match(same, /Stage mode: https:\/\/storyboard\.example\/setlists\/set-1\/stage/);

  const evilPath = unfold(buildShowCalendarIcs({
    id: "show-1",
    title: "Trees",
    startsAt: START,
    stagePath: "//evil.example",
    appOrigin: "https://storyboard.example"
  }, NOW));
  assert.equal(evilPath.includes("evil.example"), false);
  assert.equal(evilPath.includes("Stage mode:"), false);

  const evilOrigin = unfold(buildShowCalendarIcs({
    id: "show-1",
    title: "Trees",
    startsAt: START,
    stagePath: "/setlists/set-1/stage",
    appOrigin: "//evil.example"
  }, NOW));
  assert.equal(evilOrigin.includes("evil.example"), false);
  assert.match(evilOrigin, /Stage mode: \/setlists\/set-1\/stage/);

  const absolute = unfold(buildShowCalendarIcs({
    id: "show-1",
    title: "Trees",
    startsAt: START,
    stagePath: "https://evil.example/stage",
    appOrigin: "https://storyboard.example"
  }, NOW));
  assert.equal(absolute.includes("evil.example"), false);
});

test("calendar filenames are safe ASCII dated slugs", () => {
  assert.equal(showCalendarFilename({ title: "Trees", startsAt: START, timezone: "America/Chicago" }), "2026-12-12-trees.ics");
  assert.equal(showCalendarFilename({ title: "Trees", startsAt: START, timezone: null }), "2026-12-12-trees.ics");
  assert.equal(showCalendarFilename({ title: "Trees", startsAt: START, timezone: "UTC" }), "2026-12-13-trees.ics");
  assert.equal(showCalendarFilename({ title: "Café Night", startsAt: START, timezone: "America/Chicago" }), "2026-12-12-cafe-night.ics");
  assert.equal(showCalendarFilename({ title: "../../etc/passwd", startsAt: START, timezone: "America/Chicago" }), "2026-12-12-etc-passwd.ics");
  assert.equal(showCalendarFilename({ title: "Trees\r\n.ics", startsAt: START, timezone: "America/Chicago" }), "2026-12-12-trees-ics.ics");
  assert.equal(showCalendarFilename({ title: "🎵", startsAt: START, timezone: "America/Chicago" }), "storyboard-show.ics");
  assert.equal(showCalendarFilename({ title: "Trees", startsAt: "nope" }), "storyboard-show.ics");
  assert.equal(showCalendarFilename({ title: "***", startsAt: START }).includes("/"), false);
  assert.equal(showCalendarFilename({ title: "***", startsAt: START }), "storyboard-show.ics");
});

test("an unreadable id still gets a stable ASCII uid", () => {
  const first = unfold(buildShowCalendarIcs({ id: "🎵", title: "Trees", startsAt: START }, NOW));
  const second = unfold(buildShowCalendarIcs({ id: "🎵", title: "Other", startsAt: START }, NOW));
  const other = unfold(buildShowCalendarIcs({ id: "🎸", title: "Trees", startsAt: START }, NOW));
  const uid = first.match(/UID:(storyboard-event-h[0-9a-f]{16}@storyboard\.local)/)?.[1];
  assert.ok(uid);
  assert.match(second, new RegExp(`UID:${uid.replace(/[.]/g, "\\.")}`));
  assert.equal(other.includes(uid), false);
});

test("directions use only recorded venue fields on maps.google.com", () => {
  assert.equal(
    buildVenueDirectionsUrl({ venueName: "Trees", address: "2709 Elm St", city: "Dallas", state: "TX" }),
    `https://maps.google.com/?q=${encodeURIComponent("Trees, 2709 Elm St, Dallas, TX")}`
  );
  assert.equal(buildVenueDirectionsUrl({ venueName: "  ", address: "\n", city: null, state: " \u0000 " }), null);
  assert.equal(buildVenueDirectionsUrl({}), null);

  const poisoned = buildVenueDirectionsUrl({
    venueName: "Trees\r\nhttps://evil.example",
    city: "Dallas",
    url: "https://evil.example/phish",
    locationName: "Alex house"
  });
  const parsed = new URL(poisoned);
  assert.equal(parsed.origin, "https://maps.google.com");
  assert.equal(parsed.pathname, "/");
  assert.equal(poisoned.includes("\n"), false);
  assert.equal(poisoned.includes("\r"), false);
  assert.equal(poisoned.includes("Alex"), false);
  const query = parsed.searchParams.get("q");
  assert.equal(query.includes("evil.example"), true);
  assert.equal(query.includes("\n"), false);
  assert.equal(query.startsWith("https://"), false);
});
