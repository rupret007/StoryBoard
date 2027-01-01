import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const module = "../src/app/(app)/booking-agent/booking-push.tsx";
// Rendered while a confirmed show sat on Jan 9; the show later moved to Jan 8.
const stale = ["2030-01-07", "2030-01-08", "2030-01-14"];
const current = ["2030-01-07", "2030-01-09", "2030-01-14"];

function mount(respond) {
  const reads = [];
  let harness;
  const { BookingPush } = loadWebModule(module, { imports: {
    react: { useState: (...args) => harness.useState(...args), useRef: (...args) => harness.useRef(...args) },
    "@/lib/api": { scopedApiFetch: (artistId) => async (path, init) => {
      assert.equal(artistId, "test-band");
      reads.push(`${init?.method ?? "GET"} ${path}`);
      return respond();
    } }
  } });
  harness = mountComponent(BookingPush);
  const props = { artistId: "test-band", dates: stale, horizonDays: 60, artistName: "River Road Trio" };
  const render = () => renderToStaticMarkup(harness.render(props));
  const tap = (date, checked = true) => elements(harness.render(props))
    .find(({ props }) => Array.isArray(props.children) && props.children.some((child) => child?.props?.dateTime === date))
    .props.children[0].props.onChange({ currentTarget: { checked } });
  return { reads, render, tap };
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
  const { reads, render, tap } = mount(() => { throw new Error("offline"); });
  await tap("2030-01-07");
  const offered = render();
  assert.match(offered, /Unsent draft.*We’re available on Mon, Jan 7\./);
  assert.match(offered, /could not be rechecked/);
  assert.deepEqual(reads, ["GET /booking-profile/open-dates"]);

  await tap("2030-01-07", false);
  assert.doesNotMatch(render(), /Unsent draft/);
  assert.deepEqual(reads, ["GET /booking-profile/open-dates"]);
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
