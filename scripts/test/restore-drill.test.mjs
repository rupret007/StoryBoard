import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, linkSync, mkdtempSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assertFreshPath, compareCounts, fenceTarget, healthSummary, newestDump, parseArguments, parseCopyCounts, parseSha256,
  portBelongsTo, removeThrowawayContainer, runDrill, sourceDatabase, waitForHealth
} from "../restore-drill.mjs";

const quiet = { log: () => {} };

function openPort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

async function untilOpen(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise((done) => {
      const socket = connect(port, "127.0.0.1");
      socket.once("connect", () => { socket.end(); done(true); });
      socket.once("error", () => done(false));
    });
    if (open) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`nothing opened port ${port}`);
}

test("fenceTarget only accepts a confirmed throwaway name that is not the source database", () => {
  assert.equal(fenceTarget("storyboard_restore_test_pilot", "storyboard_restore_test_pilot", "storyboard_demo"), "storyboard_restore_test_pilot");
  assert.throws(() => fenceTarget("storyboard_demo", "storyboard_demo", "storyboard_demo"), /throwaway/);
  assert.throws(() => fenceTarget("storyboard_restore_test_pilot", "storyboard_restore_test_other", "storyboard_demo"), /throwaway/);
  assert.throws(() => fenceTarget("storyboard_restore_test_pilot", undefined, "storyboard_demo"), /throwaway/);
  assert.throws(() => fenceTarget("storyboard_restore_test_pilot", "storyboard_restore_test_pilot", "storyboard_restore_test_pilot"), /came from/);
});

test("newestDump picks the newest dump that has a checksum sidecar", () => {
  const directory = mkdtempSync(join(tmpdir(), "restore-drill-"));
  const older = join(directory, "a.dump"), newer = join(directory, "b.dump"), orphan = join(directory, "c.dump");
  for (const path of [older, newer, orphan]) writeFileSync(path, "x");
  writeFileSync(`${older}.sha256`, "0".repeat(64) + "  a.dump\n");
  writeFileSync(`${newer}.sha256`, "1".repeat(64) + "  b.dump\n");
  utimesSync(older, new Date(1000), new Date(1000));
  utimesSync(newer, new Date(2000), new Date(2000));
  utimesSync(orphan, new Date(3000), new Date(3000));
  assert.equal(newestDump(directory), newer);
});

test("parseSha256 reads a sha256sum sidecar and refuses anything else", () => {
  assert.deepEqual(parseSha256(`${"a".repeat(64)}  dump.dump\n`), { sha256: "a".repeat(64), filename: "dump.dump" });
  assert.throws(() => parseSha256("not a checksum"), /SHA-256/);
});

test("sourceDatabase reads the archive header and refuses one without a source", () => {
  assert.equal(sourceDatabase("; Archive created at 2026-12-26\n;     dbname: storyboard_demo\n;     TOC Entries: 947\n"), "storyboard_demo");
  assert.throws(() => sourceDatabase("; Archive created at 2026-12-26\n"), /source database/);
});

test("parseCopyCounts counts COPY rows per table and compareCounts reports differences", () => {
  const sql = [
    "COPY public.\"Artist\" (id) FROM stdin;",
    "1",
    "2",
    "\\.",
    "COPY public.\"BandEvent\" (id) FROM stdin;",
    "\\.",
    "COPY public.\"SocialReplyDraft\" (id) FROM stdin;",
    "7",
    "\\."
  ].join("\n");
  const counts = parseCopyCounts(sql);
  assert.deepEqual([...counts], [["Artist", 2], ["BandEvent", 0], ["SocialReplyDraft", 1]]);
  assert.deepEqual(compareCounts(new Map([["Artist", 2], ["BandEvent", 0], ["SocialReplyDraft", 1]]), counts), []);
  assert.deepEqual(compareCounts(new Map([["Artist", 2], ["SocialReplyDraft", 1]]), counts), [{ table: "BandEvent", dumped: 0, restored: null }]);
  assert.deepEqual(compareCounts(new Map([["Artist", 3], ["BandEvent", 0], ["SocialReplyDraft", 1]]), counts), [{ table: "Artist", dumped: 2, restored: 3 }]);
});

test("parseArguments accepts the -- separator pnpm forwards and still refuses junk", () => {
  const expected = { "--backups": "/b", "--target": "storyboard_restore_test_x", "--receipt": "/r.json" };
  assert.deepEqual(parseArguments(["--backups", "/b", "--target", "storyboard_restore_test_x", "--receipt", "/r.json"]), expected);
  assert.deepEqual(parseArguments(["--", "--backups", "/b", "--target", "storyboard_restore_test_x", "--receipt", "/r.json"]), expected);
  assert.throws(() => parseArguments(["--backups", "/b", "--backups", "/c", "--receipt", "/r.json"]), /Invalid or repeated/);
  assert.throws(() => parseArguments(["--backups", "/b", "--receipt", "--target"]), /Invalid or repeated/);
  assert.throws(() => parseArguments(["--backups", "/b", "--target", "t"]), /required/);
});

test("assertFreshPath refuses a path that already exists, including links to a dump", () => {
  const directory = mkdtempSync(join(tmpdir(), "restore-drill-"));
  const dump = join(directory, "nightly.dump"), hardLink = join(directory, "hard.json"), symlink = join(directory, "sym.json");
  const dangling = join(directory, "dangling.json"), missing = join(directory, "missing.json");
  writeFileSync(dump, "PGDMP");
  linkSync(dump, hardLink);
  symlinkSync(dump, symlink);
  symlinkSync(missing, dangling);
  assertFreshPath(missing, "receipt");
  for (const path of [dump, hardLink, symlink, dangling, directory]) {
    assert.throws(() => assertFreshPath(path, "receipt"), /refusing to overwrite/);
  }
  assert.throws(() => assertFreshPath(join(directory, "no-such-dir", "r.json"), "receipt"), /directory/);
});

test("runDrill refuses a receipt that points at the backup before it reads or writes anything", async () => {
  const directory = mkdtempSync(join(tmpdir(), "restore-drill-"));
  const dump = join(directory, "nightly.dump");
  writeFileSync(dump, "PGDMP");
  writeFileSync(`${dump}.sha256`, `${"a".repeat(64)}  nightly.dump\n`);
  const options = {
    "--backups": directory, "--target": "storyboard_restore_test_nightly", "--confirm-disposable": "storyboard_restore_test_nightly",
    "--receipt": dump, "--admin": "/bin/false"
  };
  // The fake dump would fail pg_restore; reaching that means the receipt was not refused first.
  await assert.rejects(runDrill(options, quiet), /receipt path already exists/);
  assert.equal(readFileSync(dump, "utf8"), "PGDMP");
  await assert.rejects(runDrill({ ...options, "--receipt": join(directory, "r.json") }, quiet), /pg_restore/);
  assert.equal(existsSync(join(directory, "r.json")), false);
});

test("healthSummary keeps only the API name and status", () => {
  assert.deepEqual(healthSummary({ name: "storyboard-api", status: "ok", queue: { depth: 3 }, databaseUrl: "postgresql://u:p@h/db" }), { name: "storyboard-api", status: "ok" });
  assert.throws(() => healthSummary({ status: "ok", rows: ["private"] }), /without the StoryBoard API/);
  assert.throws(() => healthSummary({ name: "storyboard-api", status: "degraded" }), /without the StoryBoard API/);
  assert.throws(() => healthSummary(null), /without the StoryBoard API/);
});

test("waitForHealth rejects a server that already holds the API port", async () => {
  const port = await openPort();
  const squatter = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ name: "storyboard-api", status: "ok" }));
  });
  await new Promise((done) => squatter.listen(port, "127.0.0.1", done));
  const idle = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    assert.equal(portBelongsTo(port, idle.pid), false);
    await assert.rejects(waitForHealth(port, idle, 5_000), /Another process is answering/);
  } finally {
    idle.kill("SIGKILL");
    await new Promise((done) => squatter.close(done));
  }
});

test("waitForHealth accepts the drill's own child and returns only its name and status", { skip: !existsSync("/proc/net/tcp") }, async () => {
  const port = await openPort();
  const script = `require("node:http").createServer((q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ name: "storyboard-api", status: "ok", queue: { depth: 1 } })); }).listen(${port}, "127.0.0.1")`;
  const app = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
  try {
    await untilOpen(port);
    assert.equal(portBelongsTo(port, app.pid), true);
    assert.equal(portBelongsTo(port, process.pid), false);
    assert.deepEqual(await waitForHealth(port, app, 5_000), { name: "storyboard-api", status: "ok" });
  } finally {
    app.kill("SIGKILL");
  }
});

test("removeThrowawayContainer reports a removal it cannot confirm", () => {
  const seen = [];
  const runner = (...responses) => (command, args) => { seen.push([command, ...args]); return responses.shift(); };
  const gone = { status: 0 }, listed = { status: 0, stdout: "storyboard_restore_test_nightly_redis\n" };
  assert.deepEqual(removeThrowawayContainer("c", runner(gone, { status: 0, stdout: "" })), { ok: true });
  assert.deepEqual(seen[0], ["docker", "rm", "-f", "c"]);
  assert.deepEqual(seen[1], ["docker", "ps", "-a", "--filter", "name=^c$", "--format", "{{.Names}}"]);
  const failures = [
    [{ status: 1 }, gone],
    [{ error: new Error("ENOENT"), status: null }, gone],
    [gone, listed],
    [gone, { status: 1, stdout: "" }]
  ];
  for (const responses of failures) {
    const result = removeThrowawayContainer("c", runner(...responses));
    assert.equal(result.ok, false);
    assert.match(result.error, /by hand/);
  }
});
