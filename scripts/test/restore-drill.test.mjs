import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, watch, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assertFreshPath, compareCounts, fenceTarget, healthSummary, newestDump, parseArguments, parseCopyCounts, parseSha256,
  portBelongsTo, redisRunArgs, removeThrowawayContainer, runDrill, sourceDatabase, waitForHealth
} from "../restore-drill.mjs";

const quiet = { log: () => {} };

const apiTestPort = Number(process.env.RESTORE_TEST_PORT ?? 0);
const redisTestPort = apiTestPort ? apiTestPort + 1 : 0;

function openPort(preferred = apiTestPort) {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(preferred, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => done(port)); });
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
  assert.deepEqual(seen[0], ["docker", "rm", "-f", "-v", "c"]);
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

test("host-network Redis binds only IPv4 loopback and requires a per-run password without exposing it in argv", () => {
  const password = "synthetic-password";
  const args = redisRunArgs("test_redis", 4405, password);
  assert.deepEqual(args.slice(args.indexOf("redis:7") + 1, args.indexOf("--user")),
    ["redis-server", "--bind", "127.0.0.1", "--port", "4405", "--save", "", "--appendonly", "no"]);
  assert.deepEqual(args.slice(args.indexOf("--user"), -3), ["--user", "default", "reset", "on",
    "#" + createHash("sha256").update(password).digest("hex")]);
  assert.equal(args.join(" ").includes(password), false);
});

// Exercise the real CLI through restore and cleanup without touching PostgreSQL or Docker.
function drillFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "nightly-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = "storyboard_restore_test_fixture";
  const args = ["scripts/restore-drill.mjs", "--backups", dir, "--receipt", join(dir, "receipt.json"),
    "--target", target, "--confirm-disposable", target, "--admin", "admin"];
  const env = { PATH: dir };
  writeFileSync(join(dir, "test.dump"), "test");
  writeFileSync(join(dir, "test.dump.sha256"), createHash("sha256").update("test").digest("hex") + "  test.dump\n");
  function stub(name, script) {
    writeFileSync(join(dir, name), `#!/bin/sh
set -eu
DIR=\${0%/*}
if [ -n "\${PGHOSTADDR-}\${PGSERVICE-}" ]; then : > "$DIR/redirect"; fi
${script}`, { mode: 0o700 });
  }
  stub("admin", 'echo "$1" >> "$DIR/actions"; echo 0');
  const tables = ["Artist", "Operator", "ArtistMembership", "BandEvent", "SocialReplyDraft"];
  stub("pg_restore", `case "$1" in
    --list) echo "; dbname: source" ;;
    --data-only) printf '%s\\n' '${tables.map(table => `COPY public."${table}" (id) FROM stdin;\n\\.`).join("\n")}' ;;
  esac`);
  stub("psql", `echo '${tables.map(table => table + "|0").join("\n")}'`);
  stub("docker", `echo "$1" >> "$DIR/actions"
    case "$1" in
      run) echo "$*" > "$DIR/args"; exit 125 ;;
      ps) if [ ! -f "$DIR/removed" ]; then echo fixture; fi ;;
      rm) : > "$DIR/removed" ;;
    esac`);
  return { dir, args, env, stub };
}

test("a docker run that creates Redis then exits 125 still removes it and drops the database and role", (t) => {
  const { dir, args, env } = drillFixture(t);
  if (redisTestPort) args.push("--redis-port", String(redisTestPort));
  const result = spawnSync(process.execPath, args, { env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /docker run failed/);
  assert.match(readFileSync(join(dir, "args"), "utf8"), /--bind 127\.0\.0\.1 /);
  assert.match(readFileSync(join(dir, "actions"), "utf8"), /rm\nps\ndropdb\npsql\n$/);
  assert.equal(existsSync(join(dir, "receipt.json")), false);
});

test("IPv6 localhost cannot answer IPv4 health but an IPv4-mapped listener can", async (t) => {
  const port = await openPort();
  const v6 = createServer();
  await new Promise((done, fail) => {
    v6.once("error", fail);
    v6.listen(port, "::1", done);
  });
  t.after(() => v6.close());
  for (const host of ["127.0.0.1", "::ffff:127.0.0.1"]) {
    const child = spawn(process.execPath, ["-e", `require("node:http").createServer().listen(${port}, "${host}")`], { stdio: "ignore" });
    try {
      await untilOpen(port);
      assert.equal(portBelongsTo(port, child.pid), true, host);
      assert.equal(portBelongsTo(port, process.pid), false);
    } finally {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  }
});

test("the receipt counts user accounts separately from memberships and keeps counts off stdout", (t) => {
  const { dir, args, env } = drillFixture(t);
  const result = spawnSync(process.execPath, [...args, "--skip-app", "true"], { env, encoding: "utf8" });
  assert.equal(result.status, 0);
  const { steps } = JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8"));
  assert.equal(steps.find(step => step.proof).proof.users.table, "Operator");
  assert.doesNotMatch(result.stdout, /Counts|->/);
});

test("the drill accepts an allocated Redis port and refuses malformed or shared ports", () => {
  const required = ["--backups", "/b", "--target", "t", "--receipt", "/r", "--api-port", "4404"];
  assert.equal(parseArguments([...required, "--redis-port", "4405"])["--redis-port"], "4405");
  for (const port of ["4404", "0", "65536", "4405@elsewhere"]) {
    assert.throws(() => parseArguments([...required, "--redis-port", port]), /port/);
  }
  assert.throws(() => parseArguments(["--backups", "/b", "--target", "t", "--receipt", "/r", "--api-port", "4404@elsewhere"]), /port/);
});

async function appFixture(t, script) {
  const fixture = drillFixture(t);
  const { dir, args, env, stub } = fixture;
  const redisPort = await openPort(redisTestPort);
  const redis = createServer();
  const watcher = watch(dir, (_, file) => {
    if (file === "start") {
      watcher.close();
      redis.listen(redisPort, "127.0.0.1");
    }
  });
  t.after(() => { watcher.close(); redis.close(); });
  args.push("--redis-port", String(redisPort), "--api-port", String(await openPort()));
  env.TMPDIR = dir;
  env.PROVIDER_TOKEN = "synthetic";
  stub("docker", 'echo "$1" >> "$DIR/actions"; if [ "$1" = run ]; then : > "$DIR/start"; fi');
  if (script) {
    const main = join(dir, "app.cjs");
    writeFileSync(main, `setTimeout(() => process.exit(2), 5000).unref();\n${script}`);
    stub("node", `exec "${process.execPath}" "${main}"`);
  }
  const child = spawn(process.execPath, args, { env, timeout: 8000, killSignal: "SIGKILL" });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { output += data; });
  const [status, signal] = await once(child, "close");
  assert.equal(signal, null);
  assert.match(readFileSync(join(dir, "actions"), "utf8"), /rm\nps\ndropdb\npsql\n$/);
  return { dir, status, output };
}

test("a missing API executable fails inside cleanup", async (t) => {
  const { status, output } = await appFixture(t);
  assert.equal(status, 1);
  assert.match(output, /API.*start/);
});

for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
  test(`${signal} during a stalled health request stops the API and cleans up`, async (t) => {
    const { dir, status, output } = await appFixture(t, `
      process.on("SIGTERM", () => { require("fs").writeFileSync(__dirname + "/stopped", "yes"); process.exit(0); });
      require("http").createServer(() => process.kill(process.ppid, "${signal}")).listen(Number(process.env.API_PORT), "127.0.0.1");`);
    assert.equal(status, 1);
    assert.match(output, new RegExp(signal));
    assert.ok(existsSync(join(dir, "stopped")));
    assert.equal(existsSync(join(dir, "receipt.json")), false);
  });
}

test("the API starts outside dotenv paths with workers off and proves both dependencies are ready", async (t) => {
  const { dir, status } = await appFixture(t, `
    const e = process.env;
    const isolated = process.cwd().startsWith(__dirname + "/") && !e.PROVIDER_TOKEN &&
      e.API_LISTEN_HOST === "127.0.0.1" && e.ENABLE_QUEUE_WORKER === "false" &&
      e.BOOKING_AGENT_SCHEDULER_ENABLED === "false" && new URL(e.REDIS_URL).password.length > 30 &&
      new URL(e.DATABASE_URL).pathname === "/storyboard_restore_test_fixture";
    require("http").createServer((req, res) => {
      require("fs").appendFileSync(__dirname + "/probes", req.url + "\\n");
      const ready = { status: "ready", database: isolated, redis: true, workerEnabled: false, workerRunning: false };
      res.end(JSON.stringify({ name: "storyboard-api", private: "do-not-record", ...(req.url === "/ready" ? ready : {status:"ok"}) }));
    }).listen(Number(e.API_PORT), e.API_LISTEN_HOST);`);
  assert.equal(status, 0);
  assert.match(readFileSync(join(dir, "probes"), "utf8"), /\/health\n\/ready/);
  assert.doesNotMatch(readFileSync(join(dir, "receipt.json"), "utf8"), /do-not-record/);
});

test("a healthy API with no database connection cannot pass the drill", async (t) => {
  const { dir, status } = await appFixture(t, `
    require("http").createServer((req,res) => res.end(JSON.stringify({
      name: "storyboard-api", status: req.url === "/health" ? "ok" : "ready",
      database: false, redis: true, workerEnabled: false, workerRunning: false
    }))).listen(Number(process.env.API_PORT), "127.0.0.1");`);
  assert.equal(status, 1);
  assert.equal(existsSync(join(dir, "receipt.json")), false);
});

test("a reserved Redis port already in use cannot steer the API to an existing service", async (t) => {
  const { args, env, dir } = drillFixture(t);
  const other = createServer();
  other.listen(redisTestPort, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  const result = spawnSync(process.execPath, [...args, "--redis-port", String(other.address().port)], { env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /port.*in use/i);
  assert.doesNotMatch(readFileSync(join(dir, "actions"), "utf8"), /run/);
});

test("ambient libpq settings cannot redirect the restore or its cleanup", (t) => {
  const { dir, args, env } = drillFixture(t);
  env.PGHOSTADDR = "192.0.2.1";
  env.PGSERVICE = "foreign";
  const result = spawnSync(process.execPath, [...args, "--skip-app", "true"], { env, encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(existsSync(join(dir, "redirect")), false);
});
