import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  isSavedSetupShow, nextUpcomingDay, parsePastedSetup, PASTE_MAX_CHARS, PASTE_MAX_SHOWS, PASTE_REASONS, pastedFactInput, savedFactText, setupImportSchema, setupShowRecord
} from "../dist/index.js";

// Made-up band, people, venues and web addresses only.
const today = "2026-12-25";
const parse = (text, more = {}) => parsePastedSetup(text, { today, bandName: "Harbor Lights", ...more });
const one = (line) => {
  const found = parse(`Shows\n${line}`);
  assert.equal(found.shows.length, 1, line);
  const show = found.shows[0];
  return { ...show, place: show.venue === null ? null : found.venues[show.venue] };
};

const pasted = `Harbor Lights is a four piece indie rock band from Tulsa, Oklahoma. We write songs about small towns and long drives.

We usually draw 80 people at home and play a 45 minute set. Rooms of 100 to 300 suit us best.

Members: Ana Reed (vocals, guitar), Joe Park - drums, Sam Ortiz - bass

Website: https://harborlights.example

Upcoming shows
Sat, Mar 13, 2027 - Harbor Hall, Tulsa, OK - 8pm
Mar 20, 2027 @ The Blue Door, Oklahoma City, OK - doors 7pm / show 8pm
Date TBA - Cedar Room, Norman, OK
Something with Dave, maybe spring??`;

const flagsOf = (show) => Object.values(show.flags).filter(Boolean);

test("a bio and show list become facts, and what is missing or unclear stays that way", () => {
  const found = parse(pasted);
  assert.deepEqual(Object.fromEntries(found.facts.map((fact) => [fact.key, fact.value])), {
    bookingPitch: pasted.split("\n\nMembers")[0], homeCity: "Tulsa", homeRegion: "OK", genres: "indie rock",
    typicalDraw: "80", setLengthMinutes: "45", targetCapacity: "100 to 300"
  });
  assert.deepEqual(found.people.map(({ name, instruments }) => [name, instruments]), [
    ["Ana Reed", ["vocals", "guitar"]], ["Joe Park", ["drums"]], ["Sam Ortiz", ["bass"]]
  ]);
  assert.deepEqual(found.venues.map(({ name, city, region, flag }) => [name, city, region, flag]), [
    ["Harbor Hall", "Tulsa", "OK", null], ["The Blue Door", "Oklahoma City", "OK", null], ["Cedar Room", "Norman", "OK", null]
  ]);
  assert.deepEqual(found.shows.map((show) => [show.day, show.time, show.venue, flagsOf(show)]), [
    ["2027-03-13", "20:00", 0, []], ["2027-03-20", "20:00", 1, []], [null, null, 2, ["No date on your list, so it is blank."]]
  ]);
  assert.equal(found.shows[1].notes, "Doors 7:00 PM");
  assert.deepEqual(found.unused, [
    { line: "Website: https://harborlights.example", reason: PASTE_REASONS.web },
    { line: "Something with Dave, maybe spring??", reason: PASTE_REASONS.unclear }
  ]);
});

test("dates are read as written and never completed", () => {
  for (const line of ["2027-03-14 Harbor Hall", "3/14/2027 Harbor Hall", "3/14/27 - Harbor Hall", "Mar 14, 2027 Harbor Hall",
    "March 14th 2027 Harbor Hall", "14 March 2027 Harbor Hall", "Sunday, March 14, 2027: Harbor Hall", "Harbor Hall - Sun 14 Mar '27", "• 1. Mar 14 2027 | Harbor Hall"]) {
    const show = one(line);
    assert.equal(show.day, "2027-03-14", line);
    assert.equal(show.place?.name, "Harbor Hall", line);
    assert.deepEqual(flagsOf(show), [], line);
  }
  const noYear = one("Sun Mar 14 - Harbor Hall, Tulsa, OK");
  assert.deepEqual([noYear.day, noYear.monthDay, flagsOf(noYear)], [null, { month: 3, day: 14, weekday: 0 }, ["No year on your list, so the date is blank."]]);
  for (const [line, flag] of [
    ["Mar 14-16, 2027 Harbor Hall", /more than one day/], ["Mar 14 & 15, 2027 - Harbor Hall", /more than one day/],
    ["Jan 7, 8, and 9 2027 - Harbor Hall", /more than one day/], ["Jan 7, Jan 14, Jan 21 2027 - Harbor Hall", /more than one day/],
    ["Feb 30, 2027 - Harbor Hall", /does not exist/], ["March 2027 - Harbor Hall", /no day/], ["Every Thursday - Harbor Hall", /repeats/],
    ["Friday - Harbor Hall", /weekday but no date/], ["TBA - Harbor Hall", /No date/], ["Harbor Hall, Tulsa, OK", /No date/]
  ]) {
    const show = one(line);
    assert.equal(show.day, null, line);
    assert.match(show.flags.date, flag, line);
    assert.equal(show.place?.name, "Harbor Hall", line);
  }
  assert.match(one("Sat, Mar 14, 2027 - Harbor Hall").flags.date, /says Saturday, but this date is a Sunday/);
  assert.equal(parse("Shows 2027\n3/14 Harbor Hall").shows[0].day, "2027-03-14");
  assert.equal(parse("Shows\n21/3/2027 Harbor Hall\n4/3/2027 Cedar Room").shows[1].day, "2027-03-04");
  assert.equal(parse("Shows\nMarch 2027\nFri 5 Harbor Hall, Tulsa").shows[0].day, "2027-03-05");
});

test("a year is offered only from the calendar and only when the weekday agrees", () => {
  assert.equal(nextUpcomingDay({ month: 3, day: 14, weekday: null }, today), "2027-03-14");
  assert.equal(nextUpcomingDay({ month: 12, day: 25, weekday: null }, today), today);
  assert.equal(nextUpcomingDay({ month: 3, day: 14, weekday: 0 }, today), "2027-03-14");
  assert.equal(nextUpcomingDay({ month: 3, day: 14, weekday: 6 }, today), null);
  assert.equal(nextUpcomingDay({ month: 2, day: 29, weekday: null }, today), "2028-02-29");
});

test("start times keep doors, ranges and missing AM or PM apart", () => {
  for (const [text, time, notes, flags] of [
    ["8pm", "20:00", "", 0], ["8:30 p.m.", "20:30", "", 0], ["7.30pm", "19:30", "", 0], ["20:00", "20:00", "", 0], ["noon", "12:00", "", 0], ["11am", "11:00", "", 0],
    ["8-11pm", "20:00", "Time on your list: 8-11pm", 0], ["10pm-1am", "22:00", "Time on your list: 10pm-1am", 0], ["11-2am", "23:00", "Time on your list: 11-2am", 0],
    ["doors 7 / show 8", "20:00", "Doors 7:00 PM", 1], ["7:30", "19:30", "", 1], ["doors 7pm", null, "Doors 7:00 PM", 0], ["", null, "", 0]
  ]) {
    const show = one(`Mar 14, 2027 - Harbor Hall, Tulsa, OK - ${text}`);
    assert.deepEqual([show.time, show.notes, flagsOf(show).length, show.place?.name, show.place?.city], [time, notes, flags, "Harbor Hall", "Tulsa"], text);
  }
});

test("venues, towns and events are found in the usual orders", () => {
  for (const [text, name, city, region, title] of [
    ["Harbor Hall, Tulsa, OK", "Harbor Hall", "Tulsa", "OK", null], ["Harbor Hall (Tulsa, OK)", "Harbor Hall", "Tulsa", "OK", null],
    ["Tulsa, OK - Harbor Hall", "Harbor Hall", "Tulsa", "OK", null], ["Tulsa, OK @ Harbor Hall", "Harbor Hall", "Tulsa", "OK", null],
    ["Harbor Hall Tulsa OK", "Harbor Hall", "Tulsa", "OK", null], ["Harbor Hall in Tulsa", "Harbor Hall", "Tulsa", null, null],
    ["Harbor Hall, Tulsa, Oklahoma 74103", "Harbor Hall", "Tulsa", "OK", null], ["Harbor Hall, 12 Main St, Tulsa, OK", "Harbor Hall", "Tulsa", "OK", null],
    ["Spring Fling @ Harbor Hall, Tulsa", "Harbor Hall", "Tulsa", null, "Spring Fling"], ["Spring Fling - Harbor Hall - Tulsa, OK", "Harbor Hall", "Tulsa", "OK", "Spring Fling"],
    ["Happy Hour at The Dock, Norman, OK", "The Dock", "Norman", "OK", "Happy Hour"], ["The Lantern, London, UK", "The Lantern", "London", "UK", null],
    ["The Depot, Park City, UT", "The Depot", "Park City", "UT", null], ["45th Street Pub, Dallas, TX", "45th Street Pub", "Dallas", "TX", null]
  ]) {
    const show = one(`Mar 14, 2027 - ${text}`);
    assert.deepEqual([show.place?.name, show.place?.city, show.place?.region, show.title], [name, city, region, title], text);
  }
  const noTown = one("Mar 14, 2027 - Harbor Hall");
  assert.deepEqual([noTown.place.city, noTown.place.flag], [null, "No town on your list. Add it to save this venue."]);
  const party = one("Jun 5, 2027 Private party, Edmond, OK");
  assert.deepEqual([party.venue, party.title, party.city], [null, "Private party", "Edmond, OK"]);
});

test("entries spread over several lines, tables and labels are one show each", () => {
  for (const text of [
    "MAR\n14\n2027\nHarbor Hall\nTulsa, OK\nSun 8:00 PM\nTickets", "Sunday, March 14, 2027 at 8:00 PM\nHarbor Hall\n12 Main Street, Tulsa, OK 74103\nGet Tickets",
    "Date\tVenue\tCity\tState\tTime\n2027-03-14\tHarbor Hall\tTulsa\tOK\t20:00", "2027-03-14,Harbor Hall,Tulsa,OK,20:00",
    "Date: March 14, 2027\nVenue: Harbor Hall\nCity: Tulsa, OK\nTime: 8pm", "Venue: Harbor Hall\nCity: Tulsa, OK\nDate: March 14, 2027\nTime: 8pm",
    "Shows\nHarbor Hall, Tulsa, OK\nMarch 14, 2027 8pm"
  ]) {
    const found = parse(text);
    assert.equal(found.shows.length, 1, text);
    assert.deepEqual([found.shows[0].day, found.shows[0].time, found.venues[0].name, found.venues[0].city, found.venues[0].region],
      ["2027-03-14", "20:00", "Harbor Hall", "Tulsa", "OK"], text);
  }
  const vault = parse("Sat, Mar 13, 2027\nThe Vault\n1200 Main Street\nTulsa, OK\n8pm");
  assert.deepEqual([vault.shows.length, vault.shows[0].time, vault.shows[0].notes, vault.venues[0].name, vault.venues[0].city], [1, "20:00", "Address: 1200 Main Street", "The Vault", "Tulsa"]);
  const event = parse("Mar 14, 2027\nSongwriter Night\nThe Blue Door\nOklahoma City, OK");
  assert.deepEqual([event.shows[0].title, event.venues[0].name, event.venues[0].city], ["Songwriter Night", "The Blue Door", "Oklahoma City"]);
});

test("cancelled, past and repeated shows start left out, and prices and links stay text", () => {
  assert.match(one("Mar 14, 2027 CANCELLED Harbor Hall, Tulsa, OK").leftOut, /cancelled/);
  assert.equal(one("Mar 14, 2025 Harbor Hall, Tulsa, OK").leftOut, "This date has passed.");
  assert.equal(parse("Shows\nMar 14, 2027 Harbor Hall\nMar 14, 2027 Harbor Hall").shows[1].leftOut, "This show is on your list twice.");
  const busy = one("Mar 14, 2027 Harbor Hall, Tulsa, OK $500 guarantee, 21+, https://tickets.example/1 call Dana 918-555-0100 or dana@example.com");
  assert.equal(busy.place.name, "Harbor Hall");
  assert.match(busy.notes, /\$500 guarantee/);
  assert.match(busy.notes, /Link on your list: https:\/\/tickets\.example\/1/);
  assert.doesNotMatch(JSON.stringify(busy.notes), /555|dana@/i);
});

test("labels fill the profile, contact details do not, and history in a bio is not a show", () => {
  const found = parse(`Genre: Rock, blues & soul\nHometown: Tulsa, OK\nDraw: 80-120\nSet length: 2 hours\nCapacity: 100-300\nEPK: harborlights.example/epk
Booking: Ana Reed ana@example.com\nInstagram: @harborlights\nName: Harbor Lights
Bio: We met in 2019.\nMarch 14, 2019 was the day we played our first show at Harbor Hall in Tulsa.`);
  assert.deepEqual(found.facts.map(({ key, value }) => [key, value]), [
    ["bookingPitch", "We met in 2019.\nMarch 14, 2019 was the day we played our first show at Harbor Hall in Tulsa."],
    ["genres", "Rock, blues, soul"], ["homeCity", "Tulsa"], ["homeRegion", "OK"], ["typicalDraw", "80"], ["setLengthMinutes", "120"],
    ["targetCapacity", "100 to 300"], ["pressKitUrl", "https://harborlights.example/epk"]
  ]);
  assert.match(found.facts.find((fact) => fact.key === "typicalDraw").flag, /lower number/);
  assert.deepEqual(found.unused.map((row) => row.reason), [PASTE_REASONS.contact, PASTE_REASONS.social, PASTE_REASONS.name]);
  assert.equal(found.shows.length, 0);
});

test("no line disappears, whatever order the lines are in", () => {
  const pool = [...pasted.split("\n"), "Tickets", "MARCH 2027", "14 Harbor Hall", "3/21 - Spring Fling", "Lineup", "Kim", "@harborlights", "About us",
    "ana@example.com", "918-555-0100", "Mar 5 2027", "Tulsa, OK", "doors 7", "???", "- - -", "Bio", "Contact", "Venue: Harbor Hall", "Draw: lots", "Every Friday - Cedar Room",
    "More dates coming soon!", "24/7", "99/99/2027", "Mar 14 2027 (", "EPK: soon", "🎸", "x".repeat(400)].filter(Boolean);
  let seed = 7;
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const flat = (text) => text.toLowerCase().replace(/[^\p{L}\d]+/gu, "");
  for (let round = 0; round < 300; round++) {
    const lines = Array.from({ length: 12 }, () => pool[Math.floor(next() * pool.length)]);
    const found = parse(lines.join(next() > 0.5 ? "\n" : "\n\n"));
    const kept = flat([...found.facts.flatMap((row) => [row.value, row.source]), ...found.people.map((row) => row.source), ...found.shows.map((row) => row.source),
      ...found.unused.map((row) => row.line), ...found.headings].join(" "));
    for (const line of lines) {
      const value = line.replace(/^(?:Bio|About us):?\s*/, "");
      assert.ok(kept.includes(flat(value)), `lost "${line}" from ${JSON.stringify(lines)}`);
    }
    for (const show of found.shows) assert.ok(show.venue === null || found.venues[show.venue]);
  }
});

test("a long or hostile paste is read quickly and within limits", () => {
  const many = Array.from({ length: PASTE_MAX_SHOWS + 5 }, (_, i) => `Mar 14, 2027 - Room ${i} Hall, Tulsa, OK`).join("\n");
  const found = parse(`Shows\n${many}`);
  assert.equal(found.shows.length, PASTE_MAX_SHOWS);
  assert.equal(found.unused.filter((row) => row.reason === PASTE_REASONS.tooMany).length, 5);
  for (const piece of ["a.", "1-", "Mar 1 ", "with ", "A ", ", ", "(", "$1/", "a@", " | ", "from A", "1:1", "http://a.", "\t", "and 1 "]) {
    const started = performance.now();
    parse(`Shows\n${piece.repeat(Math.floor(PASTE_MAX_CHARS / piece.length)).slice(0, PASTE_MAX_CHARS)}`);
    const lines = Array(33).fill(piece.repeat(600).slice(0, 600)).join("\n");
    parse(lines);
    parse(`Shows\n${lines}`);
    assert.ok(performance.now() - started < 3000, `${JSON.stringify(piece)} took ${performance.now() - started} ms`);
  }
});

test("reviewed values become profile fields or say how to fix them", () => {
  assert.deepEqual(pastedFactInput("genres", "rock, blues, rock"), { ok: true, profile: { genres: ["rock", "blues"] } });
  assert.deepEqual(pastedFactInput("targetCapacity", "100 - 300"), { ok: true, profile: { targetCapacityMin: 100, targetCapacityMax: 300 } });
  assert.deepEqual(pastedFactInput("typicalDraw", "1,200"), { ok: true, profile: { typicalDraw: 1200 } });
  for (const [key, value] of [["targetCapacity", "300 to 100"], ["targetCapacity", "100"], ["typicalDraw", "lots"], ["typicalDraw", "12.5"], ["setLengthMinutes", "0"],
    ["pressKitUrl", "javascript:alert(1)"], ["liveVideoUrl", "harborlights"], ["bookingPitch", "x".repeat(4001)], ["homeCity", " "]]) {
    assert.equal(pastedFactInput(key, value).ok, false, `${key} ${value.slice(0, 20)}`);
  }
  assert.equal(savedFactText("targetCapacity", { targetCapacityMin: 100, targetCapacityMax: 300, genres: [] }), "100 to 300");
  assert.equal(savedFactText("homeCity", null), "");
});

test("a show gets a calendar time only from both a date and a start time", () => {
  assert.deepEqual(setupShowRecord({ day: "2027-03-13", time: "20:00", notes: null }, "America/Chicago"), { ok: true, startsAt: "2027-03-14T02:00:00.000Z", notes: null });
  assert.deepEqual(setupShowRecord({ day: "2027-03-13", time: null, notes: "$10" }, "America/Chicago"),
    { ok: true, startsAt: null, notes: "Show date: Sat, Mar 13, 2027. Start time not recorded.\n$10" });
  assert.deepEqual(setupShowRecord({ day: null, time: "20:00", notes: null }, "America/Chicago"), { ok: true, startsAt: null, notes: "Start time: 8:00 PM. Full date not recorded." });
  assert.deepEqual(setupShowRecord({ day: null, time: null, notes: null }, "America/Chicago"), { ok: true, startsAt: null, notes: null });
  assert.equal(setupShowRecord({ day: "2027-03-14", time: "02:30", notes: null }, "America/Chicago").ok, false);
  const show = { title: "Harbor Hall", startsAt: "2027-03-14T02:00:00.000Z", venue: { name: "Harbor Hall", city: "Tulsa" }, place: null, notes: null };
  assert.equal(isSavedSetupShow(show, { ...show, title: "Spring Fling", venue: { name: " harbor  hall", city: "TULSA" } }), true);
  assert.equal(isSavedSetupShow(show, { ...show, startsAt: null }), false);
  const undated = { ...show, startsAt: null, notes: "Show date: Sat, Mar 13, 2027. Start time not recorded." };
  assert.equal(isSavedSetupShow(undated, undated), true);
  assert.equal(isSavedSetupShow(undated, { ...undated, notes: "Show date: Sat, Mar 20, 2027. Start time not recorded." }), false);
});

test("the save request refuses unknown fields, bad references and an empty save", () => {
  const body = { requestKey: randomUUID(), expectedProfileVersion: null, timezone: "America/Chicago", profile: {}, people: [],
    venues: [{ name: "Harbor Hall", city: "Tulsa", region: "OK" }], shows: [{ title: "Harbor Hall", day: null, time: null, venue: 0, place: null, notes: null }] };
  assert.equal(setupImportSchema.safeParse(body).success, true);
  for (const change of [{ venues: [], shows: [] }, { venues: [] }, { timezone: "Mars/Base" }, { requestKey: "x" }, { text: "raw paste" }, { profile: { preferredShowDays: [1] } },
    { profile: { targetCapacityMin: 5 } }, { shows: [{ ...body.shows[0], day: "2027-02-30" }] }, { shows: [{ ...body.shows[0], guaranteeMinor: 1 }] }]) {
    assert.equal(setupImportSchema.safeParse({ ...body, ...change }).success, false, JSON.stringify(change));
  }
});

test("a price beside a start time stays a price", () => {
  for (const [text, time, notes, flags] of [
    ["$10 - 8pm", "20:00", "$10", 0], ["$5 - 8pm", "20:00", "$5", 0], ["$15 - 8pm", "20:00", "$15", 0], ["€10 - 8pm", "20:00", "€10", 0],
    ["$10-15 - 8pm", "20:00", "$10-15", 0], ["$10 to 8pm", "20:00", "$10", 0], ["$10 - 7:30pm", "19:30", "$10", 0], ["$10 doors 7pm, show 8pm", "20:00", /\$10/, 0],
    ["$10 at the door - 8pm", "20:00", "$10 at the door", 0], ["$10 adv / $12 door - 8pm", "20:00", "$10 adv / $12 door", 0], ["$10, doors - 7pm, show 8pm", "20:00", /Doors 7:00 PM/, 0],
    ["$10 - 8-11pm", "20:00", /\$10/, 0], ["8pm - $10", "20:00", "$10", 0], ["8 to 11pm", "20:00", "Time on your list: 8 to 11pm", 0]
  ]) {
    const show = one(`Mar 13, 2027 - Harbor Hall, Tulsa, OK - ${text}`);
    assert.deepEqual([show.time, flagsOf(show).length, show.place?.name, show.place?.city, show.title], [time, flags, "Harbor Hall", "Tulsa", null], text);
    if (typeof notes === "string") assert.equal(show.notes, notes, text);
    else assert.match(show.notes, notes, text);
  }
  // "Stage 2 - 8pm" can be a room number or a start and an end, so the person is asked.
  assert.match(one("Mar 13, 2027 - Harbor Hall Stage 2 - 8pm").flags.time, /Check/);
});

test("under a month heading, a street number, a clock time or an age limit is not another show", () => {
  const rows = (text) => { const found = parse(text); return found.shows.map((show) => [show.day, show.time, show.venue === null ? null : found.venues[show.venue].name, show.venue === null ? null : found.venues[show.venue].city]); };
  for (const [address, time] of [["12 Main Street, Tulsa, OK", "8:00 PM"], ["12 Main St, Tulsa, OK 74103", "8 PM"], ["4 Broadway, Tulsa, OK", "8 pm"], ["12 Main Street Tulsa OK", "8 - 11 PM"], ["21 and up\n9 Oak Ave.\nTulsa, OK", "8pm"]]) {
    assert.deepEqual(rows(`March 2027\nSat 13\nHarbor Hall\n${address}\n${time}`), [["2027-03-13", "20:00", "Harbor Hall", "Tulsa"]], address);
    assert.deepEqual(rows(`March 2027\nSat 13\nHarbor Hall\n${address}\n${time}\nSat 20\nCedar Room\n4 Oak Ave, Norman, OK\n9pm`),
      [["2027-03-13", "20:00", "Harbor Hall", "Tulsa"], ["2027-03-20", "21:00", "Cedar Room", "Norman"]], `${address}, twice`);
  }
  assert.deepEqual(rows("March 2027\n5 Harbor Hall, Tulsa, OK 8pm\n12 Cedar Room, Norman, OK\n19 - The Blue Door\n26: The Vault, Dallas, TX"), [
    ["2027-03-05", "20:00", "Harbor Hall", "Tulsa"], ["2027-03-12", null, "Cedar Room", "Norman"], ["2027-03-19", null, "The Blue Door", null], ["2027-03-26", null, "The Vault", "Dallas"]
  ]);
  assert.deepEqual(rows("March 2027\nSat 13 8pm\nHarbor Hall\n100 Main Street, Tulsa, OK\n$10\nSat 20 9pm\nCedar Room\n200 Oak Ave\nNorman, OK\n21+"),
    [["2027-03-13", "20:00", "Harbor Hall", "Tulsa"], ["2027-03-20", "21:00", "Cedar Room", "Norman"]]);
  // The venue on the date line, a time before the venue, and days without weekdays.
  const both = [["2027-03-13", "20:00", "Harbor Hall", "Tulsa"], ["2027-03-20", "21:00", "Cedar Room", "Norman"]];
  for (const text of [
    "Sat 13 - Harbor Hall\n12 Main Street, Tulsa, OK\n8:00 PM\nSat 20 - Cedar Room\n14 Oak Ave, Norman, OK\n9pm", "Sat 13 Harbor Hall, Tulsa, OK\n12 Main Street\n8 PM\nSat 20 Cedar Room, Norman, OK\n14 Oak Ave\n9 PM",
    "Sat 13 - Harbor Hall\n12 Elm, Tulsa, OK\n8 - 11 PM\nSat 20 - Cedar Room\n25 Oak, Norman, OK\n9 - 11 PM", "Sat 13 - 8pm - Harbor Hall, Tulsa, OK\nSat 20 - 9pm - Cedar Room, Norman, OK",
    "13 - 8pm - Harbor Hall, Tulsa, OK\n20 - 9pm - Cedar Room, Norman, OK", "13 - Harbor Hall\n12 Main Street, Tulsa, OK\n8:00 PM\n20 - Cedar Room\n4 Elm, Norman, OK\n9pm"
  ]) assert.deepEqual(rows(`March 2027\n${text}`), both, text);
  assert.deepEqual(rows("March 2027\nSat 6 - 8pm - Harbor Hall, Tulsa, OK\n12 Cedar Room, Norman, OK"), [["2027-03-06", "20:00", "Harbor Hall", "Tulsa"], ["2027-03-12", null, "Cedar Room", "Norman"]]);
  const pair = parse("March 2027\n20 & 21 - The Blue Door, Tulsa, OK").shows;
  assert.deepEqual([pair.length, pair[0].day, pair[0].title], [1, null, null]);
  assert.match(pair[0].flags.date, /more than one day/);
  assert.deepEqual(rows("March 2027\n4th Street Pub, Tulsa, OK"), [[null, null, "4th Street Pub", "Tulsa"]]);
});

test("a month without a year keeps the heading's year only while the months move forward", () => {
  assert.deepEqual(parse("October 2026\n2 Harbor Hall\nDecember\n28 Harbor Hall").shows.map((show) => show.day), ["2026-10-02", "2026-12-28"]);
  const turned = parse("December 2026\n28 Harbor Hall\nJanuary\n9 Cedar Room\nFebruary\n6 The Blue Door");
  assert.deepEqual(turned.shows.map((show) => [show.day, show.monthDay && [show.monthDay.month, show.monthDay.day], show.flags.date]), [
    ["2026-12-28", null, null], [null, [1, 9], "No year on your list, so the date is blank."], [null, [2, 6], "No year on your list, so the date is blank."]
  ]);
  assert.deepEqual(parse("December 2026\nDec 28 - Harbor Hall\nJan 9 - Cedar Room").shows.map((show) => [show.day, show.leftOut]), [["2026-12-28", null], [null, null]]);
  for (const [text, days] of [
    ["Shows 2026\nOct 3 - Harbor Hall\nDec 28 - Harbor Hall\nJan 9 - Cedar Room\nFeb 6 - The Blue Door", ["2026-10-03", "2026-12-28", null, null]],
    ["Shows 2026\nDec 28 - Harbor Hall\nJan 9, 2027 - Cedar Room\nFeb 6 - The Blue Door", ["2026-12-28", "2027-01-09", null]],
    ["2025\nDec 5 - Harbor Hall\nOct 2 - Cedar Room\nMar 3 - The Blue Door", ["2025-12-05", "2025-10-02", "2025-03-03"]],
    ["Shows 2027\nMar 5 - Harbor Hall\nMay 7 - Cedar Room\nApr 9 - The Blue Door", ["2027-03-05", "2027-05-07", "2027-04-09"]]
  ]) assert.deepEqual(parse(text).shows.map((show) => show.day), days, text);
});

test("a fact sheet's town and music link are not shows, and a guessed town says so", () => {
  const sheet = parse("City: Tulsa, OK\nGenre: indie rock\nMusic: https://harborlights.example");
  assert.equal(sheet.shows.length, 0);
  assert.deepEqual(sheet.facts.map(({ key, value, flag }) => [key, value, Boolean(flag)]), [["homeCity", "Tulsa", true], ["homeRegion", "OK", true], ["genres", "indie rock", false]]);
  assert.deepEqual(sheet.unused, [{ line: "Music: https://harborlights.example", reason: PASTE_REASONS.web }]);
  for (const text of ["City: Tulsa, OK\nVenue: Harbor Hall\nDate: March 14, 2027\nMusic: 8pm", "Date: March 14, 2027\nVenue: Harbor Hall\nCity: Tulsa, OK\nMusic: 8pm\nDoors: 7pm"]) {
    const found = parse(text);
    assert.deepEqual([found.facts.length, found.shows.length, found.shows[0].day, found.shows[0].time, found.venues[0].city], [0, 1, "2027-03-14", "20:00", "Tulsa"], text);
  }
  assert.match(one("Mar 13, 2027 - Harbor Hall, Bixby - 8pm").place.flag, /We read “Bixby” as the town/);
  const set = one("Mar 13, 2027 - Harbor Hall, acoustic set - 8pm");
  assert.deepEqual([set.place.name, set.place.city, set.notes], ["Harbor Hall", null, "acoustic"]);
});

test("only names under a members heading become people", () => {
  const found = parse(`Members:
Ana Reed - vocals, guitar
Joe van der Berg (drums)
Sam Ortiz Jr. lead guitar
Kim Lee - bass https://kimlee.example
Find us at https://harborlights.example/epk
For booking visit https://harborlights.example/book
Music on Spotify: https://music.example/harborlights
Hear us on Bandcamp: https://harborlights.example/hear
Merch at https://harborlights.example/shop
Music on Spotify
Follow the band
Write to ana@example.com for dates
Based in Duluth, MN`);
  assert.deepEqual(found.people.map(({ name, instruments }) => [name, instruments]), [
    ["Ana Reed", ["vocals", "guitar"]], ["Joe van der Berg", ["drums"]], ["Sam Ortiz Jr.", ["lead guitar"]], ["Kim Lee", ["bass"]]
  ]);
  assert.deepEqual(found.people.map(({ flag }) => flag), [null, null, null, null]);
  // A title under the names looks like a name. Without an instrument beside it, the person is asked.
  assert.deepEqual(parse("Members:\nAna Reed - vocals\nLatest News").people.map(({ name, flag }) => [name, Boolean(flag)]), [["Ana Reed", false], ["Latest News", true]]);
  assert.deepEqual(parse("Members: Ana Reed, Joe Park").people.map(({ flag }) => flag), [null, null]);
  assert.deepEqual(found.facts.map(({ key, value, flag }) => [key, value, Boolean(flag)]), [["homeCity", "Duluth", true], ["homeRegion", "MN", true]]);
  assert.deepEqual(found.unused.map((row) => row.reason), [...Array(5).fill(PASTE_REASONS.web), PASTE_REASONS.unclear, PASTE_REASONS.unclear, PASTE_REASONS.contact]);
});
