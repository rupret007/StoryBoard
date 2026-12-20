import assert from "node:assert/strict";
import test from "node:test";
import { BAND_COUNT, P95_TARGET_MS, percentile, runBandLoad, VOLUME_MULTIPLIER, withSimulatedApi } from "../load-test-bands.mjs";

test("percentile reports p95 from unsorted samples", () => {
  assert.equal(percentile([10, 40, 20, 30, 50], 95), 50);
});

test("10 bands at 2x request volume keep simulated API p95 under 800 ms", async () => {
  const result = await withSimulatedApi(undefined, (baseUrl) => runBandLoad({ baseUrl }));
  assert.equal(result.bands, BAND_COUNT);
  assert.equal(result.requests, BAND_COUNT * 8 * VOLUME_MULTIPLIER);
  assert.equal(result.targetMs, P95_TARGET_MS);
  assert.equal(result.ok, true);
  assert.ok(result.p95 < P95_TARGET_MS, `p95 ${result.p95} exceeded ${P95_TARGET_MS}`);
});
