import test from "node:test";
import assert from "node:assert/strict";
import {
  SHOW_FORECAST_COPY, SHOW_FORECAST_GUARDED_PHRASES, SHOW_FORECAST_MIN_COMPARABLES, SHOW_FORECAST_POLICY, SHOW_FORECAST_SMALL_SAMPLE,
  assertNoShowForecastText, bookingCopyLintViolations, normalizeShowForecastText, showForecast, showForecastOutboundAllowed,
  showForecastQuantile, showForecastSeasonLabel, showForecastTextLeaks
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
  // Below SHOW_FORECAST_SMALL_SAMPLE the range runs from the lowest to the highest comparable.
  assert.deepEqual(result.draw, { low: 80, likely: 100, high: 140, n: 3 });
  assert.deepEqual(result.bandNet, { low: 30000, likely: 40000, high: 70000, n: 3 });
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
  const few = showForecast(target(), [90, 95, 100, 105, 110, 900].map((attendance) => show({ attendance })));
  assert.equal(few.draw.likely, 103);
  assert.deepEqual([few.draw.low, few.draw.high], [90, 900], "a small sample shows the whole spread, outlier included");
  const enough = showForecast(target(), [90, 95, 100, 105, 110, 115, 120, 125, 900].map((attendance) => show({ attendance })));
  assert.equal(enough.draw.likely, 110);
  assert.equal(enough.draw.low, 94);
  assert.ok(enough.draw.high > 125 && enough.draw.high < 900, "with enough shows the 90th percentile damps one outlier");
});

test("small samples widen to the lowest and highest comparable, and every range stays ordered", () => {
  assert.equal(SHOW_FORECAST_SMALL_SAMPLE, 8);
  const values = [140, 60, 100, 75, 130, 90, 115, 85, 120, 95, 70, 110];
  for (let n = SHOW_FORECAST_MIN_COMPARABLES; n <= values.length; n += 1) {
    const used = values.slice(0, n);
    const { draw } = showForecast(target(), used.map((attendance) => show({ attendance })));
    const sorted = [...used].sort((a, b) => a - b);
    assert.equal(draw.n, n);
    assert.ok(draw.low <= draw.likely && draw.likely <= draw.high, `n=${n}: ${draw.low} / ${draw.likely} / ${draw.high}`);
    if (n < SHOW_FORECAST_SMALL_SAMPLE) assert.deepEqual([draw.low, draw.high], [sorted[0], sorted.at(-1)], `n=${n}`);
    else assert.deepEqual([draw.low, draw.high], [showForecastQuantile(used, 0.1), showForecastQuantile(used, 0.9)], `n=${n}`);
  }
});

test("winter is labelled by the span it crosses, so December and January read the same", () => {
  assert.equal(showForecastSeasonLabel(2026, 12), "Winter 2026-27");
  assert.equal(showForecastSeasonLabel(2027, 1), "Winter 2026-27");
  assert.equal(showForecastSeasonLabel(2027, 2), "Winter 2026-27");
  assert.equal(showForecastSeasonLabel(2027, 3), "Spring 2027");
  assert.equal(showForecastSeasonLabel(2027, 11), "Fall 2027");
  assert.equal(showForecastSeasonLabel(1999, 12), "Winter 1999-00");
  const result = showForecast(target({ date: "2027-01-08" }), [show({ date: "2026-12-11" }), show({ date: "2027-01-15" }), show({ date: "2026-01-16" })]);
  assert.deepEqual(result.comparables.map((row) => row.when).sort(), ["Winter 2025-26", "Winter 2026-27", "Winter 2026-27"]);
});

test("losing shows count; band take-home can be negative", () => {
  const result = showForecast(target(), [show({}, { netMinor: -5000 }), show({}, { netMinor: 10000 }), show({}, { netMinor: 20000 })]);
  assert.equal(result.bandNet.low, -5000);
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

test("the leak tripwire sees through Unicode disguises", () => {
  const disguised = [
    "Ｓｈｏｗ ｆｏｒｅｃａｓｔ: 80",                     // full-width
    "Show fore\u200Bcast: 80",                       // zero-width space inside a word
    "\u202EShow forecast\u202C: 80",                 // bidi override around it
    "Sh\u2066o\u2069w forecast: 80",                 // bidi isolates inside a word
    "Shоw fоrеcаst: 80",                              // Cyrillic о, е, а
    "SHΟW FΟRECAST: 80",                              // Greek capital omicron
    "Shöw forécast: 80",                              // accents
    "Forecast band take\u2011home: $400",             // non-breaking hyphen
    "Forecast band take\u2013home: $400",             // en dash
    "low \u2215 likely \u2215 high",                  // division slash
    "𝐅𝐨𝐫𝐞𝐜𝐚𝐬𝐭 𝐩𝐚𝐢𝐝 𝐝𝐫𝐚𝐰: 80 to 120",                   // mathematical bold
    "Forecast\u00A0paid\u00A0draw: 80",               // no-break spaces
    "policy show_forecast_internal_v\uFF11",           // full-width digit
    "s\u00ADhow forecast"                             // soft hyphen
  ];
  for (const text of disguised) {
    assert.ok(showForecastTextLeaks(text).length, JSON.stringify(text));
    assert.throws(() => assertNoShowForecastText("Hi", text), /internal only/, JSON.stringify(text));
  }
  for (const clean of [
    "Hi,\n\nThanks for the offer. Would you be open to a $500.00 guarantee for the band?",
    "Merci pour l’offre. Pouvez-vous confirmer la date ?",
    "Спасибо за предложение.",
    "The weather forecast looks fine for the patio show.",
    "Showforecast"
  ]) assert.deepEqual(showForecastTextLeaks(clean), [], clean);
  assert.equal(normalizeShowForecastText("Ｓｈ\u200Bоw"), "Show");
});

test("the guard reads SHOW_FORECAST_POLICY.outbound on every call and fails closed", () => {
  assert.equal(showForecastOutboundAllowed(), false);
  assert.equal(showForecastOutboundAllowed({ outbound: true }), true);
  for (const outbound of [false, "true", 1, null, undefined]) assert.equal(showForecastOutboundAllowed({ outbound }), false, String(outbound));
  const leak = `${SHOW_FORECAST_COPY.draw}: 80`;
  const policy = SHOW_FORECAST_POLICY;
  try {
    policy.outbound = "yes";
    assert.throws(() => assertNoShowForecastText(leak), /internal only/, "anything but true still blocks");
    policy.outbound = true;
    assert.doesNotThrow(() => assertNoShowForecastText(leak), "the guard follows the policy object as it is now");
  } finally {
    policy.outbound = false;
  }
  assert.throws(() => assertNoShowForecastText(leak), /internal only/);
});
