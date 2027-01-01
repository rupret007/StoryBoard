import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const module = "../src/app/(app)/booking-agent/booking-push.tsx";
// Rendered while a confirmed show sat on Jan 9; the show later moved to Jan 8.
const stale = ["2030-01-07", "2030-01-08", "2030-01-14"];
const current = ["2030-01-07", "2030-01-09", "2030-01-14"];

function mount(respond, signal = AbortSignal) {
  const document = { visibilityState: "visible", addEventListener(event, listener) { this[event] = listener; } };
  const reads = [];
  let harness;
  const { BookingPush } = loadWebModule(module, { globals: { AbortController, AbortSignal: signal, document }, imports: {
    react: { useCallback: fn => fn, useEffect: fn => harness.useEffect(fn),
      useState: (...args) => harness.useState(...args), useRef: (...args) => harness.useRef(...args) },
    "@/lib/api": { scopedApiFetch: (artistId) => async (path, init) => {
      assert.equal(artistId, "test-band");
      reads.push(`${init?.method ?? "GET"} ${path}`);
      return respond(init);
    } }
  } });
  harness = mountComponent(BookingPush);
  const props = { artistId: "test-band", dates: stale, horizonDays: 60, artistName: "River Road Trio" };
  const render = () => renderToStaticMarkup(harness.render(props));
  const tap = (date, checked = true) => elements(harness.render(props))
    .find(({ props }) => Array.isArray(props.children) && props.children.some((child) => child?.props?.dateTime === date))
    .props.children[0].props.onChange({ currentTarget: { checked } });
  const retry = () => elements(harness.render(props)).find(el => el.type === "button").props.onClick();
  return { reads, render, tap, retry, document };
}

test("a new draft rechecks open dates and never offers a night that was just booked", async () => {
  let release;
  const { reads, render, tap } = mount(() => new Promise((resolve) => { release = () => resolve({ dates: current, horizonDays: 60 }); }));

  assert.match(render(), /Jan 7.*Jan 8.*Jan 14/);
  assert.doesNotMatch(render(), /Unsent draft/);

  // Both nights are tapped before the recheck answers, as in an already open tab.
  const first = tap("2030-01-07");
  const second = tap("2030-01-08");
  assert.doesNotMatch(render(), /Unsent draft/, "stale nights must not reach a draft before the recheck");
  await Promise.resolve();
  release();
  await Promise.all([first, second]);

  assert.deepEqual(reads, ["GET /booking-profile/open-dates"]);
  const html = render();
  assert.match(html, /Jan 7.*Jan 9.*Jan 14/, "the vacated night is offered");
  assert.doesNotMatch(html, /<time dateTime="2030-01-08">/, "the newly booked night is gone from the choices");
  assert.doesNotMatch(html, /available on[^<]*Jan 8/, "the newly booked night never reaches the draft");
  assert.match(html, /Unsent draft.*We’re available on Mon, Jan 7\./);
  assert.match(html, /Jan 8 is no longer open/);
});

test("unchecking a night needs no recheck, and a failed recheck keeps the rendered dates", async () => {
  let offline = true;
  const { reads, render, tap, retry } = mount(() => {
    if (offline) throw new Error("offline");
    return { dates: current };
  });
  await Promise.all([tap("2030-01-07"), tap("2030-01-08")]);
  assert.match(render(), /Jan 7.*Jan 8.*Jan 14/);
  assert.match(render(), /could not be rechecked/);
  assert.doesNotMatch(render(), /Unsent draft/, "unchecked availability cannot be offered");
  assert.deepEqual(reads, ["GET /booking-profile/open-dates"]);

  await tap("2030-01-08", false);
  assert.doesNotMatch(render(), /Unsent draft/);
  assert.deepEqual(reads, ["GET /booking-profile/open-dates"]);

  offline = false;
  await retry();
  const offered = render();
  assert.match(offered, /Unsent draft.*We’re available on Mon, Jan 7\./);
  assert.doesNotMatch(offered, /could not be rechecked|Jan 8/);
  await tap("2030-01-07", false);
  assert.doesNotMatch(render(), /Unsent draft/);
  assert.deepEqual(reads, ["GET /booking-profile/open-dates", "GET /booking-profile/open-dates"]);
});

test("a night removed from the draft stays unchecked if it reopens", async () => {
  let dates = current;
  const { render, tap } = mount(() => ({ dates }));
  await tap("2030-01-08");
  assert.match(render(), /Jan 8 is no longer open/);
  dates = stale;
  await tap("2030-01-07");
  assert.match(render(), /<time dateTime="2030-01-08">/);
  assert.match(render(), /We’re available on Mon, Jan 7\./);
  assert.doesNotMatch(render(), /available on[^<]*Jan 8/);
});

test("when every night fills, the preview explains why there are no choices", async () => {
  const { render, tap } = mount(() => ({ dates: [], horizonDays: 60 }));
  await tap("2030-01-07");
  assert.match(render(), /No open dates on your preferred nights in the next 60 days/);
  assert.doesNotMatch(render(), /<ul|Unsent draft/);
});

test("a later tap cannot reuse a calendar snapshot from before a show moved", async () => {
  let release;
  const firstRead = new Promise(resolve => { release = () => resolve({ dates: stale }); });
  const { reads, render, tap } = mount(() => reads.length === 1 ? firstRead : { dates: current });
  const first = tap("2030-01-07");
  await Promise.resolve();
  assert.equal(reads.length, 1);
  const second = tap("2030-01-08");
  const pending = render();
  release();
  await Promise.all([first, second]);
  assert.match(render(), /We’re available on Mon, Jan 7\./);
  assert.match(render(), /Jan 8 is no longer open/);
  assert.equal(pending.match(/checked=""/g)?.length, 2);
  assert.doesNotMatch(pending, /Unsent draft/);
});

test("returning to a tab rechecks an existing draft before showing it again", async () => {
  let dates = stale;
  const { document, render, tap } = mount(() => ({ dates }));
  await tap("2030-01-08");
  assert.match(render(), /We’re available on Tue, Jan 8/);
  dates = current;
  const refresh = document.visibilitychange?.();
  assert.doesNotMatch(render(), /Unsent draft/);
  await refresh;
  assert.doesNotMatch(render(), /Unsent draft/);
  assert.match(render(), /Jan 8 is no longer open/);
  assert.match(render(), /<time dateTime="2030-01-09">/);
});

test("a stalled calendar read times out and lets the operator retry", async () => {
  let timeout;
  const { render, tap } = mount(({ signal }) => {
    signal?.throwIfAborted();
    return { dates: stale };
  }, {
    any: AbortSignal.any,
    timeout(ms) { timeout = ms; return AbortSignal.abort(); }
  });
  await tap("2030-01-08");
  assert.ok(timeout > 0 && timeout <= 15_000);
  assert.doesNotMatch(render(), /Checking your calendar|Unsent draft/);
  assert.match(render(), /could not be rechecked.*Check dates again/);
});
