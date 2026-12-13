import test from "node:test";
import assert from "node:assert/strict";
import {
  SHOW_FORECAST_COPY, SHOW_FORECAST_GUARDED_PHRASES, SHOW_FORECAST_MIN_COMPARABLES, SHOW_FORECAST_POLICY,
  assertNoShowForecastText, bookingCopyLintViolations, showForecast, showForecastQuantile, showForecastTextLeaks
} from "../dist/index.js";

const BAND = "band-a";
const target = (patch = {}) => ({
  artistId: BAND, date: "2027-03-12", venueId: "room-1", capacity: 200, currency: "USD", ticketPriceMinor: 1500, ...patch
});
let seq = 0;
const show = (patch = {}, settlement = {}) => {
  seq += 1;
  return {
    id: `show-${String(seq).padStart(3, "0")}`, artistId: BAND, date: "2026-03-13", venueId: "room-1", venueArtistId: BAND,
    capacity: 200, attendance: 100,
    settlement: settlement === null ? null : { artistId: BAND, status: "finalized", currency: "USD", netMinor: 40000, doorGrossMinor: 150000, ...settlement },
    ...patch
  };
};

test("the minimum is a named constant of 3 and the policy is internal and read-only", () => {
  assert.equal(SHOW_FORECAST_MIN_COMPARABLES, 3);
  assert.deepEqual(SHOW_FORECAST_POLICY, { policyVersion: "show_forecast_internal_v1", surface: "internal_read_only", outbound: false });
});

test("quantiles use linear interpolation between closest ranks", () => {
  assert.equal(showForecastQuantile([10], 0.1), 10);
  assert.equal(showForecastQuantile([30, 10, 20], 0.5), 20);
  assert.equal(showForecastQuantile([10, 20, 30], 0.1), 12);
  assert.equal(showForecastQuantile([10, 20, 30], 0.9), 28);
  assert.equal(showForecastQuantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 6); // 5.5 rounds up
  assert.throws(() => showForecastQuantile([], 0.5), RangeError);
  assert.throws(() => showForecastQuantile([1], 1.5), RangeError);
});

for (const n of [0, 1, 2]) {
  test(`${n} comparable${n === 1 ? "" : "s"} gives no forecast, only the message and the count`, () => {
    const result = showForecast(target(), Array.from({ length: n }, () => show()));
    assert.deepEqual(result, {
      policy: "show_forecast_internal_v1", status: "not_enough", comparables: n, minimum: 3, message: SHOW_FORECAST_COPY.notEnough
    });
    assert.equal("draw" in result, false);
    assert.equal("bandNet" in result, false);
  });
}

test("3 comparables give a low / likely / high range with the count, never a single number", () => {
  const result = showForecast(target(), [show({ attendance: 80 }, { netMinor: 30000 }), show({ attendance: 100 }, { netMinor: 40000 }), show({ attendance: 140 }, { netMinor: 70000 })]);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.draw, { low: 84, likely: 100, high: 132, n: 3 });
  assert.deepEqual(result.bandNet, { low: 32000, likely: 40000, high: 64000, n: 3 });
  assert.equal(result.currency, "USD");
  assert.equal(result.comparables.length, 3);
  assert.deepEqual(result.comparables[0], { when: "Spring 2026", night: "weekend", room: "same venue", capacity: "100-249" });
});

test("identical past shows still return a range object with all three points", () => {
  const result = showForecast(target(), [show(), show(), show()]);
  assert.deepEqual(result.draw, { low: 100, likely: 100, high: 100, n: 3 });
  assert.deepEqual(result.bandNet, { low: 40000, likely: 40000, high: 40000, n: 3 });
});

test("one outlier moves the high end but not the likely value", () => {
  const rows = [90, 95, 100, 105, 110, 900].map((attendance) => show({ attendance }));
  const result = showForecast(target(), rows);
  assert.equal(result.draw.likely, 103);
  assert.ok(result.draw.high > 110 && result.draw.high < 900);
  assert.equal(result.draw.low, 93);
});

test("losing shows count; band take-home can be negative", () => {
  const result = showForecast(target(), [show({}, { netMinor: -5000 }), show({}, { netMinor: 10000 }), show({}, { netMinor: 20000 })]);
  assert.equal(result.bandNet.low, -2000);
});

test("the same inputs give the same output regardless of input order", () => {
  const rows = [70, 120, 95, 140, 60].map((attendance, i) => show({ attendance, date: `2026-0${i + 1}-1${i}` }, { netMinor: attendance * 300 }));
  const forward = showForecast(target(), rows);
  const reversed = showForecast(target(), [...rows].reverse());
  assert.deepEqual(forward, reversed);
  assert.deepEqual(showForecast(target(), rows), forward);
});

test("another band's shows, venues and settlements are never used", () => {
  const own = [show(), show()];
  const foreign = [
    show({ artistId: "band-b" }), show({ venueArtistId: "band-b" }),
    { ...show(), settlement: { artistId: "band-b", status: "finalized", currency: "USD", netMinor: 1, doorGrossMinor: null } }
  ];
  const result = showForecast(target(), [...own, ...foreign]);
  assert.equal(result.status, "not_enough");
  assert.equal(result.comparables, 2);
});

test("rooms far outside the target capacity, unsettled money and other currencies are left out", () => {
  const rows = [
    show({ capacity: 1000 }), show({ capacity: 50 }),
    show({ attendance: null }, { status: "draft" }),
    show({ attendance: null }, { currency: "EUR" })
  ];
  assert.equal(showForecast(target(), rows).status, "not_enough");
  const money = showForecast(target({ currency: "EUR" }), [show({}, { currency: "EUR" }), show({}, { currency: "EUR" }), show({}, { currency: "EUR" })]);
  assert.equal(money.bandNet.n, 3);
});

test("draw can be ready while band take-home is not, and the offer's own show is excluded", () => {
  const rows = [show({}, null), show({}, null), show({}, null)];
  const result = showForecast(target(), rows);
  assert.equal(result.status, "ready");
  assert.equal(result.bandNet, null);
  assert.equal(result.currency, null);
  assert.equal(showForecast(target({ excludeShowId: rows[0].id }), rows).status, "not_enough");
});

test("closer matches win: same venue, same night type, same season, similar ticket price", () => {
  const far = Array.from({ length: 12 }, () => show({ venueId: "room-2", date: "2026-07-14", attendance: 10 }, { doorGrossMinor: null }));
  const near = [show({ attendance: 200 }), show({ attendance: 210 }), show({ attendance: 220 })];
  const result = showForecast(target(), [...far, ...near]);
  assert.equal(result.comparables.length, 12);
  assert.deepEqual(result.comparables.slice(0, 3).map((row) => row.room), ["same venue", "same venue", "same venue"]);
  assert.equal(result.comparables[3].room, "other venue");
});

test("the outbound guard catches forecaster copy and leaves normal booking copy alone", () => {
  assert.deepEqual(showForecastTextLeaks("Hi,\n\nThanks for the offer. Would you be open to a $500.00 guarantee for the band?"), []);
  assert.deepEqual(showForecastTextLeaks("The weather forecast looks fine for the patio show."), []);
  assert.deepEqual(showForecastTextLeaks("Our draw at comparable past shows has been steady."), []);
  for (const phrase of SHOW_FORECAST_GUARDED_PHRASES) {
    assert.ok(showForecastTextLeaks(`Note: ${phrase.toUpperCase()} 80 to 120`).length, phrase);
    assert.throws(() => assertNoShowForecastText("Hi", `${phrase}: 80`), /internal only/);
  }
  assert.ok(showForecastTextLeaks("policy show_forecast_internal_v1").length);
  assert.doesNotThrow(() => assertNoShowForecastText("Hi", null, undefined, ""));
  assert.deepEqual(bookingCopyLintViolations(SHOW_FORECAST_COPY.notEnough), []);
});
