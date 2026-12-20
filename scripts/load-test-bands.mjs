#!/usr/bin/env node
import http from "node:http";
import { pathToFileURL } from "node:url";

export const BAND_COUNT = 10;
export const BASELINE_REQUESTS_PER_BAND = 8;
export const VOLUME_MULTIPLIER = 2;
export const P95_TARGET_MS = 800;

export function percentile(samples, p) {
  if (!samples.length) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export async function runBandLoad({
  baseUrl,
  bands = BAND_COUNT,
  requestsPerBand = BASELINE_REQUESTS_PER_BAND * VOLUME_MULTIPLIER,
  fetchImpl = fetch
} = {}) {
  if (!baseUrl) throw new Error("baseUrl is required");
  const samples = [];
  const jobs = [];
  for (let band = 0; band < bands; band += 1) {
    for (let n = 0; n < requestsPerBand; n += 1) {
      jobs.push((async () => {
        const started = performance.now();
        const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/health`, {
          headers: { "x-artist-id": `load-band-${band + 1}` }
        });
        const elapsed = performance.now() - started;
        samples.push(elapsed);
        if (!response.ok) throw new Error(`health returned ${response.status}`);
      })());
    }
  }
  await Promise.all(jobs);
  const p95 = percentile(samples, 95);
  return {
    bands,
    requests: samples.length,
    p95,
    targetMs: P95_TARGET_MS,
    ok: p95 < P95_TARGET_MS
  };
}

export async function withSimulatedApi(handler, run) {
  const server = http.createServer(handler ?? ((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: "storyboard-api", status: "ok" }));
  }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

const isDirect = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirect) {
  const live = process.env.LOAD_TEST_API_URL?.trim();
  try {
    const result = live
      ? await runBandLoad({ baseUrl: live })
      : await withSimulatedApi(undefined, (baseUrl) => runBandLoad({ baseUrl }));
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(`Load test failed: ${error.message}`);
    process.exitCode = 1;
  }
}
