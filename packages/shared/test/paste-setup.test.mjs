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
  // A title under the names looks like a name, but it names no instrument.
  assert.deepEqual(parse("Members:\nAna Reed - vocals\nLatest News").people.map(({ name, flag }) => [name, Boolean(flag)]), [["Ana Reed", false]]);
  assert.deepEqual(parse("Members: Ana Reed, Joe Park").people.map(({ flag }) => flag), [null, null]);
  assert.deepEqual(found.facts.map(({ key, value, flag }) => [key, value, Boolean(flag)]), [["homeCity", "Duluth", true], ["homeRegion", "MN", true]]);
  assert.deepEqual(found.unused.map((row) => row.reason), [...Array(5).fill(PASTE_REASONS.web), PASTE_REASONS.unclear, PASTE_REASONS.unclear, PASTE_REASONS.contact]);
});

const bioFirst = "Harbor Lights is a folk rock band from Duluth, Minnesota that plays songs about cold water.\n\n";
const membersFirst = "Members:\nAna Reed - vocals\nJoe Park - bass\n\n";

test("sections after the members are not people", () => {
  const who = (text) => parse(text).people.map(({ name, flag }) => [name, Boolean(flag)]);
  const names = membersFirst.trim();
  const two = [["Ana Reed", false], ["Joe Park", false]];
  const after = [
    "Discography\nSlow Boats (2022)\nLow Tide EP (2024)", "Press\n\"Loud and lovely.\" - The Mobile Post\n\"A must see live.\" - Kay Moss, Gulf Weekly", "Influences\nWilco, Big Thief, The Band",
    "Influences: Wilco, Big Thief", "Achievements\nBest New Band 2024", "Label: Tin Roof Records", "Tour Manager: Kay Moss", "Sounds Like\nWilco, Big Thief", "Former Members\nKay Moss - drums",
    "Our Rig\nFender Twin\nBlue Van", "Reviews\n\"Killer guitar work\" - Kay Moss", "Words From Friends\n\"Killer guitar work\" - Kay Moss"
  ];
  for (const text of after) for (const gap of ["\n", "\n\n"]) {
    const found = parse(`${names}${gap}${text}\n\nShows\nAug 7, 2027 - The Pier House, Mobile, AL - 8pm`);
    assert.deepEqual(found.people.map(({ name, flag }) => [name, Boolean(flag)]), two, `${gap.length} ${text}`);
    assert.equal(found.shows.length, 1, text);
    // Nothing disappears: each line left out is under "Not used".
    for (const line of text.split("\n").slice(1)) assert.ok(found.unused.some((row) => line.includes(row.line) || row.line.includes(line)), line);
  }
  // Someone without an instrument between two players, and a rare instrument, are asked about.
  assert.deepEqual(who("Members:\nAna Reed\nJoe Park - bass\nKim Lee - theremin\n\nLatest News"), [["Ana Reed", true], ["Joe Park", false], ["Kim Lee", true]]);
  // The instrument on the line below the name, and a story after the instrument.
  for (const gap of ["\n", "\n\n"]) assert.deepEqual(parse(["Members\nAna Reed\nLead Vocals, guitar", "Joe Park\nBass", "Kim Lee\nDrums"].join(gap)).people.map(({ name, instruments, flag }) => [name, instruments, flag]),
    [["Ana Reed", ["Lead Vocals", "guitar"], null], ["Joe Park", ["Bass"], null], ["Kim Lee", ["Drums"], null]]);
  const story = parse("Members:\nAna Reed - vocals. Ana started singing in church and has never stopped since then.\nJoe Park - bass. Joe joined in 2019.");
  assert.deepEqual([story.people.map(({ name, instruments }) => [name, instruments]), story.facts.length, story.unused.length], [[["Ana Reed", ["vocals"]], ["Joe Park", ["bass"]]], 0, 2]);
  // Names only: the first block is the band, and each name says "Check it".
  assert.deepEqual(who("Members:\nAna Reed\nJoe Park\n\nSlow Boats\nLow Tide"), [["Ana Reed", true], ["Joe Park", true]]);
  assert.deepEqual(who("Members\n\nAna Reed\n\nJoe Park\n\nDiscography\n\nSlow Boats"), [["Ana Reed", true], ["Joe Park", true]]);
  assert.deepEqual(who("Members\nAna Reed - vocals, Joe Park - bass and Kim Lee - drums."), [["Ana Reed", false], ["Joe Park", false], ["Kim Lee", false]]);
});

test("a date goes to its own place, whichever of the two is written first", () => {
  const days = (text) => { const found = parse(text); return found.shows.map((show) => [show.day, show.time, show.venue === null ? null : found.venues[show.venue].name]); };
  const three = [["2027-08-07", "20:00", "The Pier House"], ["2027-08-14", "21:00", "Fox Den"], ["2027-08-21", "20:00", "Bar None"]];
  const list = (gap) => ["The Pier House, Mobile, AL\nAugust 7, 2027\n8:00 PM", "Fox Den, Reno, NV\nAugust 14, 2027\n9:00 PM", "Bar None, Austin, TX\nAugust 21, 2027\n8:00 PM"].join(gap);
  for (const before of ["", "Shows\n", bioFirst, membersFirst, "Harbor Lights\n", "Come see us:\n"]) for (const gap of ["\n", "\n\n"]) {
    assert.deepEqual(days(before + list(gap)), three, before + gap.length);
  }
  assert.deepEqual(days(`${list("\n")}\nSee you there!`), three);
  assert.deepEqual(days(list("\n").replaceAll("\n", "\n\n")), three);
  // An event above the place, the date between the venue and the town, and a place whose date is not set.
  for (const text of ["Summer Jam\nThe Pier House, Mobile, AL\nAug 7, 2027 8pm\n\nFall Ball\nFox Den, Reno, NV\nOct 14, 2027 9pm", "Aug 7, 2027 8pm\nSummer Jam\nThe Pier House, Mobile, AL\nOct 14, 2027 9pm\nFall Ball\nFox Den, Reno, NV"]) {
    assert.deepEqual(days(text), [["2027-08-07", "20:00", "The Pier House"], ["2027-10-14", "21:00", "Fox Den"]], text);
    assert.deepEqual(parse(text).shows.map((show) => show.title), ["Summer Jam", "Fall Ball"]);
  }
  for (const gap of ["\n", "\n\n"]) {
    const between = parse(["Lantern\nAug 7, 2027 @ 8:00 PM\nMobile, AL", "Fox Den\nAug 14, 2027 @ 9:00 PM\nReno, NV", "Bar None\nAug 21, 2027 @ 8:00 PM\nAustin, TX"].join(gap));
    assert.deepEqual(between.shows.map((show) => [show.day, between.venues[show.venue]?.name, between.venues[show.venue]?.city, show.flags.date]),
      [["2027-08-07", "Lantern", "Mobile", null], ["2027-08-14", "Fox Den", "Reno", null], ["2027-08-21", "Bar None", "Austin", null]]);
  }
  assert.deepEqual(days("The Pier House, Mobile, AL\nTBA\n\nFox Den, Reno, NV\nAug 14, 2027"), [[null, null, "The Pier House"], ["2027-08-14", null, "Fox Den"]]);
  assert.deepEqual(days(list("\n\n").replace(/^(?=Aug)/gm, "Date: ").replace(/^(?=\d)/gm, "Time: ")), three);
  for (const first of ["", "Event: Spring Jam\n"]) assert.deepEqual(days(list("\n\n").replace(/^(.+?), (.+, [A-Z]{2})$/gm, `${first}Venue: $1\nCity: $2`)), three);
  // One date is missing in the middle.
  assert.deepEqual(days(list("\n").replace("August 14, 2027\n", "")), [three[0], [null, "21:00", "Fox Den"], three[2]]);
  assert.deepEqual(days(list("\n").replace("August 14, 2027\n", "").replace(/\n\d:00 PM/g, "")), [["2027-08-07", null, "The Pier House"], [null, null, "Fox Den"], ["2027-08-21", null, "Bar None"]]);
  // Names without a venue word or a state still keep their own date.
  assert.deepEqual(days("Lantern\nMarch 13, 2027 8pm\nFox & Hen\nMarch 20, 2027 9pm"), [["2027-03-13", "20:00", "Lantern"], ["2027-03-20", "21:00", "Fox & Hen"]]);
  assert.deepEqual(days("Lantern\nMarch 13, 2027\nTulsa, OK"), [["2027-03-13", null, "Lantern"]]);
  // An opening line is not a place.
  assert.deepEqual(days("Come see us live\nMarch 13, 2027\nHarbor Hall, Tulsa, OK\nMarch 20, 2027\nCedar Room, Norman, OK"), [["2027-03-13", null, "Harbor Hall"], ["2027-03-20", null, "Cedar Room"]]);
  // Two readings stay possible, so every date says "Check it".
  const unsure = parse("Live at Harbor Hall\nMarch 13, 2027\nCedar Room, Norman, OK\nMarch 20, 2027\nThe Blue Door, Tulsa, OK").shows;
  assert.ok(unsure.length >= 2 && unsure.filter((show) => show.day).every((show) => /which place/.test(show.flags.date ?? "")));
  assert.deepEqual(days("Harbor Hall, Tulsa, OK - March 13, 2027 - 8pm\nCedar Room, Norman, OK - March 20, 2027 - 9pm"), [["2027-03-13", "20:00", "Harbor Hall"], ["2027-03-20", "21:00", "Cedar Room"]]);
  assert.deepEqual(days("March 2027\nLantern, Tulsa, OK - Sat 13 - 8pm\nCedar Room, Norman, OK (Sat 20) 9pm"), [["2027-03-13", "20:00", "Lantern"], ["2027-03-20", "21:00", "Cedar Room"]]);
  assert.equal(parse("We played Harbor Hall in Tulsa, OK on March 13, 2019").shows.length, 0);
  assert.deepEqual(days("April 9, 2027 - Edmond, OK - The Blue Door - 7:30pm"), [["2027-04-09", "19:30", "The Blue Door"]]);
  assert.deepEqual(days("April 2027\n9 - Lantern, 9 Elm Street, Edmond, OK - 7:30pm"), [["2027-04-09", "19:30", "Lantern"]]);
});

test("an extra line or a missing date never moves a date to another place", () => {
  const read = (text) => { const found = parse(text); return found.shows.map((show) => { const venue = found.venues[show.venue]; return [show.day, show.time, venue?.name ?? null, venue?.city ?? null]; }); };
  const which = (show) => /which place/.test(show.flags.date ?? "");
  const harbor = ["2027-03-13", "20:00", "Harbor Hall", "Tulsa"], cedar = ["2027-03-20", "21:00", "Cedar Room", "Norman"];
  const two = "Upcoming shows\nHarbor Hall, Tulsa, OK\nMarch 13, 2027 8pm\nCedar Room, Norman, OK\nMarch 20, 2027 9pm";
  for (const end of ["", "\nMore dates coming soon!", "\nMore dates TBA", "\nTour dates coming soon", "\n\nNew shows to be announced"]) assert.deepEqual(read(two + end), [harbor, cedar], end);
  for (const [at, title] of [[/8pm/, "8pm - Album release"], [/9pm/, "9pm - Album release"]]) {
    const text = two.replace(at, title);
    assert.deepEqual(read(text), [harbor, cedar], text);
    assert.deepEqual(parse(text).shows.map((show) => show.title).filter(Boolean), ["Album release"]);
  }
  assert.deepEqual(read(two.replace("8pm", "8pm - Spring Jam").replace("9pm", "9pm - Album release")), [harbor, cedar]);
  assert.deepEqual(read("March 13, 2027 8pm - Spring Jam\nHarbor Hall, Tulsa, OK\nMarch 20, 2027 9pm\nCedar Room, Norman, OK"), [harbor, cedar]);
  // Only one date is known.
  const one = "Upcoming shows\nHarbor Hall, Tulsa, OK\nMarch 13, 2027 8pm\nCedar Room, Norman, OK";
  for (const end of ["", "\nTBA"]) {
    assert.deepEqual(read(one + end), [harbor, [null, null, "Cedar Room", "Norman"]], end);
    assert.equal(parse(one + end).shows[1].flags.date, "No date on your list, so it is blank.");
    assert.equal(which(parse(one + end).shows[0]), !end);
  }
  assert.deepEqual(read("Harbor Hall, Tulsa, OK\nMarch 13, 2027 8pm\nCedar Room, Norman, OK\nTBA\nThe Blue Door, Edmond, OK\nTBA"), [harbor, [null, null, "Cedar Room", "Norman"], [null, null, "The Blue Door", "Edmond"]]);
  // The first date is missing and each place takes several lines.
  for (const [first, then] of [["Tulsa, OK", "Norman, OK"], ["Tulsa, OK", "Tulsa, OK"], ["12 Main Street, Tulsa, OK", "4 Oak Ave, Norman, OK"]]) {
    const text = `Harbor Hall\n${first}\n8pm\nMarch 20, 2027\nCedar Room\n${then}\n9pm`;
    assert.ok(parse(text).shows.every((show) => !show.day || which(show)), text);
    assert.deepEqual(read(`TBA\n${text}`).map(([day, , name]) => [day, name]), [[null, "Harbor Hall"], ["2027-03-20", "Cedar Room"]], text);
    assert.ok(!parse(`TBA\n${text}`).shows.some(which), text);
  }
  // The street stands below the date, the venue above it.
  const street = ["Harbor Hall\nMarch 13, 2027\n12 Main Street, Tulsa, OK\n8pm", "Cedar Room\nMarch 20, 2027\n4 Oak Ave, Norman, OK\n9pm"];
  assert.deepEqual(read(`Upcoming shows\n${street[0]}`), [harbor]);
  for (const gap of ["\n", "\n\n"]) for (const cut of [", ", "\n"]) {
    const text = street.join(gap).replace(/(Street|Ave), /g, `$1${cut}`);
    assert.deepEqual(read(text), [harbor, cedar], text);
    assert.ok(parse(text).shows.every((show) => !show.flags.date), text);
  }
  // A list that changes its style halfway says so.
  const mixed = parse("Harbor Hall, Tulsa, OK\nMarch 13, 2027 8pm\nMarch 20, 2027 9pm - Cedar Room, Norman, OK").shows;
  assert.deepEqual(mixed.map((show) => show.day), ["2027-03-13", "2027-03-20"]);
  assert.ok(which(mixed[0]) && !which(mixed[1]));
  assert.deepEqual(read("March 2027\nSat 13\nHarbor Hall\n12 Market Square, Tulsa, OK\n8pm"), [harbor]);
});

test("the same shows are read the same way in every usual layout", () => {
  const sets = [
    [["2027-03-13", "20:00", "Harbor Hall", "Tulsa", "8pm", "12 Main Street", "Saturday"], ["2027-03-20", "21:00", "Cedar Room", "Norman", "9pm", "4 Oak Ave", "Saturday"], ["2027-04-09", "19:30", "The Blue Door", "Edmond", "7:30pm", "1200 Elm Street", "Friday"]],
    [["2027-03-13", "20:00", "The Vault", "Tulsa", "8pm", "21 Main Street", "Saturday"], ["2027-03-20", "21:00", "Fox & Hen", "Norman", "9pm", "4 Oak Ave", "Saturday"], ["2027-04-09", "19:30", "Lantern", "Edmond", "7:30pm", "9 Elm Street", "Friday"]]
  ];
  const number = (show) => Number(show[0].slice(8));
  const month = (show) => show[0].startsWith("2027-03") ? "March" : "April";
  const dates = [(show) => `${show[6]}, ${month(show)} ${number(show)}, 2027`, (show) => `${Number(show[0].slice(5, 7))}/${number(show)}/2027`, (show) => `${number(show)} ${month(show)} 2027`, (show) => show[0]];
  const layouts = [
    "DATE - VENUE, TOWN, OK - TIME", "DATE | TIME | VENUE | TOWN, OK", "DATE - TOWN, OK - VENUE - TIME", "DATE - VENUE, TOWN, OK - $10 at the door - TIME",
    "DATE - VENUE, STREET, TOWN, OK - TIME", "DATE\nVENUE\nTOWN, OK\nTIME", "DATE\nVENUE\nSTREET\nTOWN, OK\nTIME", "DATE - VENUE\nSTREET, TOWN, OK\nTIME",
    "VENUE, TOWN, OK\nDATE\nTIME", "VENUE, TOWN, OK\nDATE TIME\n$10", "VENUE\nTOWN, OK\nDATE\nTIME", "VENUE\nDATE @ TIME\nTOWN, OK",
    "Spring Jam\nVENUE, TOWN, OK\nDATE\nTIME", "DATE\nSpring Jam\nVENUE, TOWN, OK\nTIME", "VENUE\nSTREET, TOWN, OK\nDATE at TIME", "VENUE\nSTREET\nTOWN, OK\nDATE\nTIME"
  ].map((text) => ([, , venue, town, time, street], date) => text.replace("DATE", date).replace("VENUE", venue).replace("STREET", street).replace("TOWN", town).replace("TIME", time));
  const fronts = ["", "Upcoming shows\n", bioFirst, membersFirst];
  const wrong = [];
  // With one date missing, its place stays without a date and no other place takes a wrong one quietly.
  const checkMissing = (text, set, missing) => {
    const found = parse(text);
    for (const show of found.shows.filter((row) => row.day)) {
      const name = found.venues[show.venue]?.name;
      const right = set.some((row, index) => index !== missing && row[0] === show.day && row[2] === name && (!show.time || row[1] === show.time));
      if (!right && !show.flags.date && !show.flags.venue) wrong.push(`missing date ${missing}: ${text}\n=> ${show.day} ${show.time} ${name}`);
    }
  };
  const check = (text, set, front) => {
    const found = parse(text);
    const read = found.shows.map((show) => [show.day, show.time, found.venues[show.venue]?.name, found.venues[show.venue]?.city]);
    if (JSON.stringify(read) !== JSON.stringify(set.map((show) => show.slice(0, 4))) || found.people.length !== (front.startsWith("Members") ? 2 : 0)) wrong.push(`${text}\n=> ${JSON.stringify(read)}`);
  };
  for (const set of sets) for (const layout of layouts) for (const gap of ["\n", "\n\n"]) for (const front of fronts) {
    for (const date of dates) check(front + set.map((show) => layout(show, date(show))).join(gap), set, front);
    for (const missing of [0, 1, 2]) {
      const texts = set.map((show, index) => index === missing ? layout(show, "@@").split("\n").filter((line) => !/^@@/.test(line) || line.length > 14).join("\n").replace(/@@(?: [-|@] )?/, "") : layout(show, dates[0](show)));
      checkMissing(front + texts.join(gap), set, missing);
    }
    for (const day of [(show) => `${show[6].slice(0, 3)} ${number(show)}`, (show) => String(number(show))]) {
      check(`${front}March 2027\n${set.slice(0, 2).map((show) => layout(show, day(show))).join(gap)}${gap}April 2027\n${layout(set[2], day(set[2]))}`, set, front);
    }
  }
  assert.equal(wrong.length, 0, `${wrong.length} misread. First:\n${wrong[0]}`);
});

test("a date counts as certain only in a list that follows one order", () => {
  const read = (text) => { const found = parse(text); return found.shows.map((show) => [show.day, found.venues[show.venue]?.name ?? show.title, /which place/.test(show.flags.date ?? "")]); };
  const wrong = [];
  /** Every date either stands at its own place or asks. */
  const safe = (text, truth) => { for (const [day, name, asks] of read(text)) if (day && !asks && truth[name] !== day) wrong.push(`${text}\n=> ${day} ${name}`); };
  const one = "2027-03-13", two = "2027-03-20", three = "2027-03-27";
  // Two places after one date.
  safe("Shows\nMarch 13, 2027\nHarbor Hall\nMarch 20, 2027\nCopper Room\nRail Club\nMarch 27, 2027\nThe Lantern Lounge", { "Harbor Hall": one, "Copper Room": two, "The Lantern Lounge": three });
  safe("SHOWS\nMARCH 13, 2027\nMICKEY'S\nTHE BLUE HERON\nMARCH 20, 2027\nDUTCH'S", { "MICKEY'S": one, "DUTCH'S": two });
  safe("Shows\nHarbor Hall\nMarch 13, 2027\nRail Club\nMickey's\nMarch 20, 2027", { "Harbor Hall": one, "Mickey's": two });
  safe("Shows\n\nMarch 13, 2027\nWillow Street Tavern\n\nMarch 20, 2027\nThe Tin Barn\n\nFoxglove Theater", { "Willow Street Tavern": one, "The Tin Barn": two });
  safe("Shows\nMarch 13, 2027 - Mickey's\nCopper Room, Norman, OK\nMarch 27, 2027 - Dutch's", { "Mickey's": one, "Dutch's": three });
  // Two nights, dates in blocks of their own, a title that shifts the list, and an empty cell.
  safe("Copper Room, Norman, OK\nMarch 13, 2027\nMarch 20, 2027\n\nHarbor Hall, Tulsa, OK\n\nRail Club, Wichita, KS\nMarch 27, 2027", { "Copper Room": one, "Rail Club": three });
  safe("Upcoming\n\nHarbor Hall, Tulsa, OK\nMarch 13, 2027\n\nCopper Room, Norman, OK\n\nMarch 20, 2027\n\nRail Club, Wichita, KS", { "Harbor Hall": one, "Copper Room": two });
  safe("Summer run\nMarch 13, 2027\n\nHarbor Hall\nMarch 20, 2027\n\nCopper Room\nMarch 27, 2027\n\nRail Club", { "Harbor Hall": one, "Copper Room": two, "Rail Club": three });
  safe("| Date | Venue | Price |\n|---|---|---|\n| 3/13/2027 | Harbor Hall | $8 |\n| 3/20/2027 | | $10 |\n| | Copper Room | $10 |\n| 3/27/2027 | Rail Club | $5 |", { "Harbor Hall": one, "Rail Club": three });
  // A line between a place and its date.
  const between = ["We love this place and can't wait to come back!", "Link: harborhall.example", "Capacity: 200", "Facebook: harborhall", "Tickets on sale February 1, 2027", "Rescheduled from January 9, 2027"];
  for (const line of between) {
    assert.deepEqual(read(`Shows\nHarbor Hall, Tulsa, OK\n${line}\nMarch 13, 2027\nCopper Room, Norman, OK\nMarch 20, 2027\nRail Club, Wichita, KS\nMarch 27, 2027`),
      [[one, "Harbor Hall", false], [two, "Copper Room", false], [three, "Rail Club", false]], line);
  }
  // The town beside the date, and the town under WHERE.
  for (const text of ["Harbor Hall\nSat 3/13/2027 - Tulsa, OK\n\nCopper Room\nSat 3/20/2027 - Norman, OK", "VENUE: Harbor Hall\nWHERE: Tulsa, OK\nWHEN: March 13, 2027\n\nVENUE: Copper Room\nWHERE: Norman, OK\nWHEN: March 20, 2027"]) {
    assert.deepEqual(read(text), [[one, "Harbor Hall", false], [two, "Copper Room", false]], text);
  }
  // Names that start with a number.
  safe("March 2027\nSat 13\n5 Points Tavern\nNorman, OK\n\nSat 20\nHarbor Hall\nTulsa, OK", { "5 Points Tavern": one, "Harbor Hall": two });
  safe("March 2027\n3 - Harbor Hall, Tulsa, OK\n9 Mile Grill, Norman, OK - date TBA\n27 - Rail Club, Wichita, KS", { "Harbor Hall": "2027-03-03", "Rail Club": three });
  assert.deepEqual(wrong, []);
  // Tidy lists are not asked about.
  for (const text of ["March 13, 2027\nHarbor Hall\nTulsa, OK\n\nMarch 20, 2027\nMickey's\nNorman, OK", "Mickey's\nMarch 13, 2027\nDutch's\nMarch 20, 2027", "3/13/2027\tHarbor Hall\tTulsa, OK\n3/20/2027\tMickey's\tNorman, OK"]) {
    assert.ok(read(text).length === 2 && read(text).every(([day, , asks]) => day && !asks), text);
  }
  assert.match(parse("March 13, 2027 - Harbor Hall, Tulsa, OK - moved to March 20").shows[0].flags.date, /another date/);
});

test("lists copied from posts, tables and notes are read", () => {
  const two = [["2027-03-13", "Harbor Hall", "Tulsa"], ["2027-03-20", "Mickey's", "Norman"]];
  for (const text of [
    "Saturday March 13th, 2027: Harbor Hall, Tulsa OK\nSaturday March 20th, 2027: Mickey's, Norman OK",
    "\u{1F33B} 3/13/2027 Harbor Hall, Tulsa OK\n\u{1F33B} 3/20/2027 Mickey's, Norman OK",
    "MAR 13, 2027 \u2605 TULSA, OK \u2605 HARBOR HALL\nMAR 20, 2027 \u2605 NORMAN, OK \u2605 MICKEY'S",
    "3/13/2027 .... Harbor Hall .... Tulsa, OK\n3/20/2027 .... Mickey's .... Norman, OK",
    "2027-03-13 // Harbor Hall // Tulsa, OK\n2027-03-20 // Mickey's // Norman, OK",
    "| Date | Venue | Location |\n|---|---|---|\n| 3/13/2027 | Harbor Hall | Tulsa, OK |\n| 3/20/2027 | Mickey's | Norman, OK |",
    "Shows\nHarbor Hall in Tulsa OK on March 13, 2027\nMickey's in Norman OK on March 20, 2027",
    "$12 / 8pm / 21+ - Mar 13, 2027 - Harbor Hall, Tulsa OK\n$15 / 9pm / 21+ - Mar 20, 2027 - Mickey's, Norman OK",
    "March 13, 2027 @ Harbor Hall (Tulsa, OK) - costume party!\nMarch 20, 2027 @ Mickey's (Norman, OK) - late show"
  ]) {
    const found = parse(text);
    assert.deepEqual(found.shows.map((show) => [show.day, found.venues[show.venue]?.name.replace(/HARBOR HALL/, "Harbor Hall").replace(/MICKEY'S/, "Mickey's"), found.venues[show.venue]?.city?.replace(/^(.)(.*)$/, (_, first, rest) => first + rest.toLowerCase())]), two, text);
  }
  assert.equal(parse("Shows\nMarch 13, 2027 - Harbor Hall, Tulsa, OK\nMarch 14, 2027 - day off").shows.length, 1);
});

test("a seat without a person and a label with an instrument word are not quiet members", () => {
  const found = parse("Members\nAna Reed - vocals, guitar\nJoel Pike - bass\nDrums - TBA\nBass Player Wanted - Omaha\nLead Single - Dusty Road\nGuitar Tech - Rob Hale");
  assert.deepEqual(found.people.filter((person) => !person.flag).map((person) => person.name), ["Ana Reed", "Joel Pike"]);
  assert.ok(!found.people.some((person) => /TBA|Omaha/.test(person.name)));
});
