// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { ApiHttpError } from "../src/lib/api.ts";

const require = createRequire(import.meta.url);
const bandEvents = [];
const flatten = (node) => Array.isArray(node) ? node.flatMap(flatten) :
  node?.props ? [node, ...flatten(node.props.children)] : [];
const content = (node) => Array.isArray(node) ? node.map(content).join("") : node?.props
  ? content(node.props.children) : typeof node === "string" ? node : "";

function load(path, api) {
  const compiled = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  }).outputText;
  const state = [];
  let cursor = 0;
  const exports = {};
  const modules = {
    react: {
      useId: () => "booking-form",
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (next) => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
      }
    },
    "@/lib/api": { ApiHttpError, apiFetch: api, scopedApiFetch: () => api },
    "./booking-conflict-warning": { BookingDatePreview: () => null },
    "@storyboard/ui": { Badge: "span" },
    "@/lib/observability/band-events": {
      captureBandEvent(event, properties) {
        bandEvents.push({ event, properties: { ...properties } });
        return { sent: true, properties };
      }
    }
  };
  runInNewContext(compiled, { exports, AbortSignal, require: (name) => modules[name] ?? require(name),
    FormData: class { constructor(fields) { this.fields = fields; } get(key) { return this.fields[key]; } } });
  return (name, props) => {
    cursor = 0;
    return flatten(exports[name](props));
  };
}

test("venue scheduling month toggles and season chip use the recorded programming window", () => {
  const render = load("../src/app/(app)/venues/venue-schedule.tsx");
  const chip = (state) => content(render("VenueSeasonChip", { window: { state, nextOpenMonth: 2 } })[0]);
  assert.equal(chip("open_now"), "Books now");
  assert.equal(chip("opens_soon"), "Books from February");
  const month = () => render("VenueSchedule", { venue: { id: "example-hall" }, artistId: "test-band" })
    .find(({ props }) => props["aria-label"] === "February");
  assert.equal(month().props["aria-pressed"], false);
  month().props.onClick();
  assert.equal(month().props["aria-pressed"], true);
});

test("Booked it labels its form and submits the date and fee to the selected artist", async () => {
  bandEvents.length = 0;
  const render = load("../src/app/(app)/booking/booked-form.tsx", async (path, options) => {
    assert.equal(path, "/booking/opportunities/example-pitch/booked");
    assert.equal(options.artistId, "test-band");
    assert.equal(options.json.feeMinor, 25000);
    assert.equal(options.json.date, "2030-02-15");
    return { opportunity: { stage: "confirmed" } };
  });
  let saved;
  const form = () => render("BookedForm", { opportunity: { id: "example-pitch" }, artistId: "test-band", onSaved: (row) => { saved = row; } });
  const [open] = form();
  assert.equal(content(open), "Booked it");
  open.props.onClick();
  const controls = form();
  for (const label of controls.filter(({ type }) => type === "label")) {
    assert.ok(controls.some(({ props }) => props.id === label.props.htmlFor));
  }
  controls[0].props.onSubmit({ preventDefault() {}, currentTarget: { date: "2030-02-15", fee: "250.00" } });
  await setImmediate();
  assert.equal(saved?.stage, "confirmed");
  assert.deepEqual(bandEvents, [{ event: "show_created", properties: { status: "confirmed" } }]);
  assert.equal(JSON.stringify(bandEvents).includes("2030"), false);
  assert.equal(JSON.stringify(bandEvents).includes("250"), false);
});

test("each venue row has a genres field that saves with the row", () => {
  const source = readFileSync(new URL("../src/app/(app)/venues/venues-client.tsx", import.meta.url), "utf8");
  assert.match(source, /aria-label=\{`Genres for \$\{venue\.name\}`\}/);
  assert.match(source, /genres: parseVenueGenres\(genres\)/);
  assert.match(source, /useState\(formatVenueGenres\(venue\.genres\)\)/);
});
