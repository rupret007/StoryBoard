import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

// Made-up band, people, venues and web addresses only.
const { EMPTY_SETUP, planReview, reviewPaste, showFromLine, showTitle } = loadWebModule("../src/lib/paste-review.ts");
const today = "2026-12-25";
const zone = "America/Chicago";
const plain = (value) => JSON.parse(JSON.stringify(value));
const review = (text, current = EMPTY_SETUP) => reviewPaste(text, { today, bandName: "Harbor Lights", current });
const edit = (found, kind, index, change) => ({ ...found, [kind]: found[kind].map((row, at) => at === index ? { ...row, ...change } : row) });
const text = `Harbor Lights is a four piece indie rock band from Tulsa, Oklahoma. We write songs about small towns and long drives.

Members: Ana Reed (vocals, guitar), Joe Park - drums

Website: https://harborlights.example

Upcoming shows
Sat, Mar 13, 2027 - Harbor Hall, Tulsa, OK - 8pm
Date TBA - Cedar Room, Norman, OK
Something with Dave, maybe spring??`;

test("a missing date stays blank and removed facts are left out of the save", () => {
  const found = review(text);
  const plan = planReview(found, EMPTY_SETUP, zone);
  assert.deepEqual(plain(plan.problems), {});
  assert.deepEqual(plain(plan.input.shows), [
    { title: "Harbor Hall", day: "2027-03-13", time: "20:00", venue: 0, place: null, notes: null },
    { title: "Cedar Room", day: null, time: null, venue: 1, place: null, notes: null }
  ]);
  assert.doesNotMatch(JSON.stringify(plan.input), /harborlights\.example|Dave/);

  // Without its venue, the show keeps the name. Without a town, a venue is not saved at all.
  const removed = planReview(edit(edit(found, "venues", 0, { on: false }), "people", 0, { on: false }), EMPTY_SETUP, zone);
  assert.deepEqual(plain(removed.input.venues), [{ name: "Cedar Room", city: "Norman", region: "OK" }]);
  assert.deepEqual([removed.input.shows[0].venue, removed.input.shows[0].place, removed.input.shows[1].venue], [null, "Harbor Hall, Tulsa, OK", 0]);
  assert.deepEqual(plain(removed.input.people), [{ name: "Joe Park", instruments: ["drums"] }]);
  assert.equal(planReview(edit(found, "venues", 1, { city: "" }), EMPTY_SETUP, zone).input.shows[1].place, "Cedar Room, OK");

  // A corrected venue name is used for every show there.
  const renamed = edit(found, "venues", 0, { name: "Harbour Hall" });
  assert.equal(showTitle(renamed, renamed.shows[0]), "Harbour Hall");
  assert.equal(planReview(renamed, EMPTY_SETUP, zone).input.shows[0].title, "Harbour Hall");
});

test("a value the band already saved is kept until the person picks the pasted one", () => {
  const current = {
    ...EMPTY_SETUP, profileVersion: "2026-12-01T00:00:00.000Z", people: ["ana reed"], venues: [{ name: "Harbor hall", city: "tulsa", region: null }],
    profile: { bookingPitch: null, homeCity: "Norman", homeRegion: "Oklahoma", genres: [], typicalDraw: null, setLengthMinutes: null, targetCapacityMin: null, targetCapacityMax: null, pressKitUrl: null, liveVideoUrl: null },
    shows: [{ title: "Harbor Hall", startsAt: "2027-03-14T02:00:00.000Z", venue: { name: "Harbor Hall", city: "Tulsa" }, place: null, notes: null }]
  };
  const found = review(text, current);
  const plan = planReview(found, current, zone);
  const id = (key) => found.facts.find((row) => row.key === key).id;
  assert.equal("homeCity" in plan.input.profile, false);
  assert.ok(plan.already.has(id("homeRegion")) && !plan.already.has(id("homeCity")));
  assert.deepEqual([...plan.already].filter((row) => !row.startsWith("fact")).sort(), ["person-0", "show-0", "venue-0"]);
  assert.deepEqual([plan.counts.people, plan.counts.venues, plan.counts.shows], [1, 1, 1]);
  assert.equal(plan.input.expectedProfileVersion, current.profileVersion);
  const at = found.facts.findIndex((row) => row.key === "homeCity");
  assert.equal(planReview(edit(found, "facts", at, { on: true }), current, zone).input.profile.homeCity, "Tulsa");
});

test("a fact that cannot be saved says how to fix it", () => {
  const found = review(text);
  const lost = planReview(edit(found, "people", 0, { name: " " }), EMPTY_SETUP, zone);
  assert.match(lost.problems["person-0"], /Add a name, or remove/);
  // Clocks skip 2:30 AM on this day in Central time.
  const skipped = planReview(edit(found, "shows", 0, { day: "2027-03-14", time: "02:30" }), EMPTY_SETUP, zone);
  assert.ok(skipped.problems["show-0"]);
  assert.equal(skipped.counts.shows, 1);
  const line = showFromLine("Something with Dave, maybe spring??", "line-1");
  const added = planReview({ ...found, shows: [line] }, EMPTY_SETUP, zone).input.shows[0];
  assert.deepEqual([added.title, added.day, added.time, added.venue], [line.title, null, null, null]);
});

test("a date without a year is kept in the notes, so two such shows stay apart", () => {
  const found = review("Shows\nSun, Mar 14 - Harbor Hall, Tulsa, OK - 8pm\nApr 11 - Harbor Hall, Tulsa, OK");
  const { shows } = planReview(found, EMPTY_SETUP, zone).input;
  assert.deepEqual(plain(shows.map(({ day, time, notes }) => [day, time, notes])), [
    [null, "20:00", "Date on your list: Sun, Mar 14. Year not recorded."], [null, null, "Date on your list: Apr 11. Year not recorded."]
  ]);
  // Once the first one is saved, only the second is new.
  const current = { ...EMPTY_SETUP, venues: [{ name: "Harbor Hall", city: "Tulsa", region: "OK" }], shows: [{ title: "Harbor Hall", startsAt: null, venue: { name: "Harbor Hall", city: "Tulsa" }, place: null,
    notes: "Start time: 8:00 PM. Full date not recorded.\nDate on your list: Sun, Mar 14. Year not recorded." }] };
  assert.deepEqual([...planReview(found, current, zone).already], ["venue-0", "show-0"]);
  // A date the person picks replaces the note.
  assert.equal(planReview(edit(found, "shows", 0, { day: "2027-03-14" }), EMPTY_SETUP, zone).input.shows[0].notes, null);
});

class ApiHttpError extends Error { constructor(status) { super("Example error"); this.status = status; } }

function screen({ answer, saved = EMPTY_SETUP } = {}) {
  let mounted;
  const requests = [];
  const { PasteSetupClient } = loadWebModule("../src/app/(app)/setup/paste/paste-setup-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" }, "next/link": { default: "a" }, "lucide-react": { X: () => null },
      react: { useState: (value) => mounted.useState(typeof value === "function" ? value() : value), useRef: (value) => mounted.useRef(value), useEffect: () => {} },
      "@/lib/api": { ApiHttpError, scopedApiFetch: (artistId) => async (path, request) => {
        requests.push([artistId, request.method ?? "GET", path, request.json && plain(request.json)]);
        return answer(request);
      } }
    }
  });
  mounted = mountComponent(PasteSetupClient);
  // The rows are stateless components, so they can be opened up in place.
  const expand = (node) => Array.isArray(node) ? node.map(expand)
    : !node || typeof node !== "object" ? node
    : typeof node.type === "function" && node.type.name ? expand(node.type(node.props))
    : { ...node, props: { ...node.props, children: expand(node.props?.children) } };
  const tree = () => mounted.render({ artistId: "test-band", bandName: "Harbor Lights", saved });
  const nodes = () => elements(expand(tree()));
  const words = (node) => typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(words).join("") : words(node?.props?.children ?? "");
  const button = (name) => nodes().find((node) => node.type === "button" && name.test(node.props["aria-label"] ?? words(node)));
  return {
    requests, button, fieldset: () => nodes().find(({ type }) => type === "fieldset"),
    type(kind, value) { nodes().find(({ type, props }) => type === "input" && props.type === kind).props.onChange({ target: { value } }); },
    html: () => renderToStaticMarkup(tree()),
    paste(value) {
      nodes().find(({ type }) => type === "textarea").props.onChange({ target: { value } });
      button(/Find the facts/).props.onClick();
    }
  };
}
const saved = { saved: { profile: 3, people: 2, venues: 2, shows: 2 }, already: { people: 0, venues: 0, shows: 0 }, repeat: false };

test("nothing is sent before the save, and a double tap sends one request", async () => {
  const page = screen({ answer: () => saved });
  page.paste(text);
  const html = page.html();
  for (const shown of [/Nothing is saved yet/, /No date on your list, so it is blank/, /Something with Dave, maybe spring/, /Web address\. We did not open it/, /Shows are saved as drafts/]) assert.match(html, shown);
  assert.doesNotMatch(html, /<a [^>]*harborlights/);
  page.button(/^Remove Joe Park/).props.onClick();
  assert.deepEqual(page.requests, []);

  const save = page.button(/^Save \d+ facts/).props.onClick;
  save(); save();
  await settle();
  assert.equal(page.requests.length, 1);
  const [artistId, method, path, body] = page.requests[0];
  assert.deepEqual([artistId, method, path], ["test-band", "POST", "/setup-import"]);
  assert.deepEqual(body.people.map(({ name }) => name), ["Ana Reed"]);
  assert.equal(body.shows[1].day, null);
  assert.match(page.html(), /Saved [^<]*2 shows/);
});

test("while a save is unknown only the same facts can be sent again, and a correction after an answer gets a new key", async () => {
  const answers = [new Error("Example network error"), new ApiHttpError(502), new ApiHttpError(429), new ApiHttpError(400), new ApiHttpError(400)];
  const page = screen({ answer: () => { throw answers.shift(); } });
  const save = async () => { page.button(/^Save/).props.onClick(); await settle(); };
  const locked = () => [page.fieldset().props.disabled, page.button(/^Back to the text/).props.disabled];
  page.paste(text);
  assert.deepEqual(locked(), [false, false]);
  for (let tries = 0; tries < 3; tries++) {
    await save();
    // A correction now could leave two shows if the first save did arrive.
    assert.deepEqual(locked(), [true, true]);
    assert.match(page.html(), /could not tell whether this was saved/);
    assert.match(page.html(), /Nothing is saved twice/);
  }
  await save();
  assert.deepEqual(locked(), [false, false]);
  page.button(/^Remove Joe Park/).props.onClick();
  await save();
  const keys = page.requests.map(([, , , body]) => body.requestKey);
  assert.deepEqual(keys.slice(1, 4), [keys[0], keys[0], keys[0]]);
  assert.notEqual(keys[4], keys[0]);
});

test("the buttons that fill many shows leave the ones the band already has alone", async () => {
  const list = "Shows\nMar 14 - Harbor Hall, Tulsa, OK\nApr 11 - Cedar Room, Norman, OK\nMay 9, 2027 - The Blue Door, Tulsa, OK";
  const notes = "Date on your list: Mar 14. Year not recorded.";
  const page = screen({ answer: () => saved, saved: { ...EMPTY_SETUP, timezone: zone, shows: [{ title: "Harbor Hall", startsAt: null, venue: { name: "Harbor Hall", city: "Tulsa" }, place: null, notes }] } });
  page.paste(list);
  assert.match(page.html(), /Already in your shows/);
  page.button(/^Use the next upcoming dates/).props.onClick();
  page.type("time", "20:00");
  page.button(/^Use for 2 shows/).props.onClick();
  assert.match(page.html(), /Already in your shows/);
  page.button(/^Save \d+ facts/).props.onClick();
  await settle();
  assert.deepEqual(page.requests[0][3].shows.map(({ title, time }) => [title, time]), [["Cedar Room", "20:00"], ["The Blue Door", "20:00"]]);
});

test("filling in the year keeps the warning that a date may belong to another place", () => {
  const page = screen({ answer: () => saved });
  page.paste("Shows\nHarbor Hall, Tulsa, OK\nMar 14\nCedar Room, Norman, OK");
  assert.match(page.html(), /which place this date belongs to/);
  page.button(/^Use the next upcoming dates/).props.onClick();
  assert.match(page.html(), /Check the year/);
  assert.match(page.html(), /which place this date belongs to/);
});

test("a change by someone else reloads the list and saves nothing", async () => {
  const page = screen({ answer: (request) => {
    if (request.method === "POST") throw new ApiHttpError(409);
    return { ...EMPTY_SETUP, people: ["Joe Park"] };
  } });
  page.paste(text);
  page.button(/^Save \d+ facts/).props.onClick();
  await settle(); await settle();
  assert.deepEqual(page.requests.map(([, method]) => method), ["POST", "GET"]);
  assert.match(page.html(), /Nothing was saved\. We updated this list/);
  assert.match(page.html(), /Already in your band/);
});
