#!/usr/bin/env node
// Nightly-dump restore drill: restore the newest private dump into a throwaway
// database on this host, compare row counts with the dump, start the API
// against the copy, then drop the throwaway database and role again.
// It never connects to the database the dump came from. See docs/backup-restore.md.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { setImmediate as yieldToSignals } from "node:timers/promises";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const disposableName = /^storyboard_restore_test_[a-z0-9_]+$/;

// An Operator can belong to several bands. Memberships are counted separately.
const proofTables = { bands: ["Artist"], users: ["Operator", "User"], shows: ["BandEvent"], drafts: ["SocialReplyDraft"] };

export function parseSha256(text) {
  const match = /^([a-f0-9]{64})\s+\*?(\S.*)$/m.exec(text ?? "");
  if (!match) throw new Error("Checksum sidecar must contain a SHA-256 digest and a filename.");
  return { sha256: match[1], filename: match[2].trim() };
}

export function newestDump(directory) {
  const candidates = readdirSync(directory)
    .filter((name) => name.endsWith(".dump"))
    .map((name) => join(directory, name))
    .filter((path) => {
      const info = lstatSync(path);
      return info.isFile() && !info.isSymbolicLink() && existsSync(`${path}.sha256`);
    });
  if (candidates.length === 0) throw new Error("No .dump with a .dump.sha256 sidecar was found in the backup directory.");
  candidates.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs || a.localeCompare(b));
  return candidates[0];
}

export function digestFile(path) {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(1024 * 1024);
  const fd = openSync(path, "r");
  try {
    let bytes;
    while ((bytes = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
  } finally { closeSync(fd); }
  return hash.digest("hex");
}

export function sourceDatabase(listOutput) {
  const match = /^;\s*dbname:\s*(\S+)\s*$/m.exec(listOutput ?? "");
  if (!match) throw new Error("Archive header does not name its source database; restore refused.");
  return match[1];
}

// The throwaway name is the only thing standing between a drill and live data.
export function fenceTarget(target, confirm, source) {
  if (!disposableName.test(target ?? "") || confirm !== target) {
    throw new Error("Drill requires a throwaway target named storyboard_restore_test_<label> and --confirm-disposable repeating that exact name.");
  }
  if (target === source) throw new Error("Refusing to restore over the database the dump came from.");
  return target;
}

// Row counts per table straight from the archive's COPY blocks. Only counts are kept.
export function parseCopyCounts(sql) {
  const counts = new Map();
  let table = null;
  for (const line of sql.split("\n")) {
    if (table === null) {
      const match = /^COPY (?:public\.)?"?([A-Za-z0-9_]+)"? \(/.exec(line);
      if (match) { table = match[1]; counts.set(table, 0); }
      continue;
    }
    if (line === "\\.") { table = null; continue; }
    counts.set(table, counts.get(table) + 1);
  }
  return counts;
}

export function compareCounts(restored, dumped) {
  const mismatches = [];
  for (const [table, dumpedCount] of dumped) {
    const restoredCount = restored.get(table);
    if (restoredCount === undefined) mismatches.push({ table, dumped: dumpedCount, restored: null });
    else if (restoredCount !== dumpedCount) mismatches.push({ table, dumped: dumpedCount, restored: restoredCount });
  }
  return mismatches;
}

export function parseArguments(argv) {
  const allowed = new Set(["--backups", "--target", "--confirm-disposable", "--receipt", "--admin", "--api-port", "--redis-port", "--skip-app"]);
  const options = {};
  // `pnpm run` forwards a "--" separator to the script; accept it so the habit cannot break the drill.
  const tokens = argv.filter((token) => token !== "--");
  for (let i = 0; i < tokens.length; i += 2) {
    if (!allowed.has(tokens[i]) || options[tokens[i]] !== undefined || !tokens[i + 1] || tokens[i + 1].startsWith("--")) {
      throw new Error("Invalid or repeated option. See docs/backup-restore.md; never pass connection URLs or passwords on the command line.");
    }
    options[tokens[i]] = tokens[i + 1];
  }
  if (!options["--backups"] || !options["--target"] || !options["--receipt"]) {
    throw new Error("--backups, --target and --receipt are required.");
  }
  const ports = [options["--api-port"] ?? "4317", options["--redis-port"]].filter(Boolean);
  if (ports.some(port => !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) || ports[0] === ports[1]) {
    throw new Error("Choose distinct API and Redis port numbers from 1 to 65535.");
  }
  return options;
}

// Do not inherit libpq routing (especially PGHOSTADDR and PGSERVICE) or
// provider credentials. Let the parent handle terminal signals between commands.
function localTool(command, args, options) {
  return spawnSync(command, args, { detached: true, encoding: "utf8", env: { PATH: process.env.PATH }, ...options });
}

function run(command, args, options) {
  const result = localTool(command, args, { maxBuffer: 256 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) {
    // Child output can carry row data, connection strings or passwords; keep it out of the receipt.
    throw new Error(`${command} ${args[0] ?? ""} failed (${result.error?.code ?? `exit ${result.status}`}). Inspect it locally; output is suppressed.`);
  }
  return result.stdout ?? "";
}

function admin(adminPrefix, args, options) {
  const [command, ...prefix] = adminPrefix.split(/\s+/);
  return run(command, [...prefix, ...args], options);
}

function freePort(requested = 0) {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", () => fail(new Error("Redis port is in use or unavailable.")));
    probe.listen(requested, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

async function waitForPort(port, timeoutMs, signal) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (await portInUse(port)) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error("Throwaway Redis did not accept connections in time.");
}

function portInUse(port) {
  return new Promise((done) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); done(true); });
    socket.once("error", () => done(false));
  });
}

// Listening socket inodes on a port that can answer 127.0.0.1, read from Linux /proc.
function loopbackListeners(port) {
  const inodes = [];
  for (const [table, v6] of [["/proc/net/tcp", false], ["/proc/net/tcp6", true]]) {
    let text;
    try { text = readFileSync(table, "utf8"); } catch { continue; }
    for (const line of text.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 10 || fields[3] !== "0A") continue; // 0A is TCP_LISTEN
      const [address, hexPort] = fields[1].split(":");
      if (Number.parseInt(hexPort, 16) !== port) continue;
      // Any address (0000…, ::) and loopback (0100007F, ::ffff:127.0.0.1); ::1 cannot answer 127.0.0.1.
      const any = /^0+$/.test(address);
      const loopback = v6 ? address === "0000000000000000FFFF00000100007F" : address === "0100007F";
      if (any || loopback) inodes.push(fields[9]);
    }
  }
  return inodes;
}

function socketInodesOf(pid) {
  const inodes = new Set();
  let fds;
  try { fds = readdirSync(`/proc/${pid}/fd`); } catch { return inodes; }
  for (const fd of fds) {
    try {
      const match = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`));
      if (match) inodes.add(match[1]);
    } catch { /* the descriptor closed meanwhile */ }
  }
  return inodes;
}

// True only when every socket answering 127.0.0.1:port is held by pid. Anything
// else (another server, or a host without /proc to tell) fails the drill.
export function portBelongsTo(port, pid) {
  const listeners = loopbackListeners(Number(port));
  if (listeners.length === 0) return false;
  const owned = socketInodesOf(pid);
  return listeners.every((inode) => owned.has(inode));
}

// Only these two fields of the health response reach the receipt.
export function healthSummary(body) {
  if (!body || typeof body !== "object" || body.name !== "storyboard-api" || body.status !== "ok") {
    throw new Error("The API port answered /health without the StoryBoard API's healthy response.");
  }
  return { name: body.name, status: body.status };
}

async function probeApi(port, child, endpoint, timeoutMs, signal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  while (!stop.aborted) {
    if (child.exitCode !== null || child.signalCode) throw new Error(`API exited before answering /${endpoint}.`);
    const response = await fetch(`http://127.0.0.1:${port}/${endpoint}`, { signal: stop, redirect: "error" }).catch(() => null);
    if (response?.ok) {
      if (!portBelongsTo(port, child.pid)) throw new Error("Another process is answering on the API port; refusing to count it as the drill's app.");
      return response.json().catch(() => null);
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  signal?.throwIfAborted();
  throw new Error(`API did not answer /${endpoint} in time.`);
}

export async function waitForHealth(port, child, timeoutMs, signal) {
  return healthSummary(await probeApi(port, child, "health", timeoutMs, signal));
}

// Redis 7 accepts a SHA-256 password verifier in its ACL. Only the API needs
// the random password itself. Neither docker inspect nor argv gets that secret.
export function redisRunArgs(name, port, password) {
  const verifier = createHash("sha256").update(password).digest("hex");
  return ["run", "-d", "--pull", "never", "--name", name, "--network", "host",
    "--label", `storyboard.drill=${name}`, "redis:7", "redis-server",
    "--bind", "127.0.0.1", "--port", String(port), "--save", "", "--appendonly", "no",
    "--user", "default", "reset", "on", `#${verifier}`, "~*", "&*", "+@all"];
}

// Removes the throwaway container and proves it is gone. A failed or
// unconfirmable removal is reported, never ignored.
export function removeThrowawayContainer(name, runner = localTool, partial = false) {
  let id = name;
  if (partial) {
    // A failed start can leave a created container. Never remove a name collision.
    const found = runner("docker", ["ps", "-a", "--filter", `label=storyboard.drill=${name}`, "--format", "{{.ID}}"], { encoding: "utf8" });
    if (found.status !== 0 || found.error) return { ok: false, error: "Check for a partially created Redis by hand." };
    id = found.stdout.trim();
    if (!id) return { ok: true };
  }
  const removed = runner("docker", ["rm", "-f", "-v", id], { stdio: "ignore" });
  if (removed.error || removed.status !== 0) return { ok: false, error: "docker rm of the throwaway Redis failed; remove it by hand." };
  const remaining = runner("docker", ["ps", "-a", "--filter", `name=^${name}$`, "--format", "{{.Names}}"], { encoding: "utf8" });
  if (remaining.error || remaining.status !== 0 || (remaining.stdout ?? "").trim() !== "") {
    return { ok: false, error: "The throwaway Redis container could not be shown to be gone; remove it by hand." };
  }
  return { ok: true };
}

// The drill never writes over anything: a receipt pointed at a dump,
// or at a hard link or symlink to one, would replace the backup.
export function assertFreshPath(path, what) {
  let parent;
  try { parent = statSync(dirname(resolve(path))); } catch { throw new Error(`The directory for the ${what} does not exist; create it first.`); }
  if (!parent.isDirectory()) throw new Error(`The directory for the ${what} is not a directory.`);
  try { lstatSync(path); } catch (error) {
    if (error.code === "ENOENT") return;
    throw new Error(`The ${what} path cannot be inspected; refusing to write it.`);
  }
  throw new Error(`The ${what} path already exists (file, directory or link); refusing to overwrite it. Choose a new path.`);
}

export async function runDrill(options, { log = console.log } = {}) {
  const controller = new AbortController();
  const interrupt = (name) => controller.abort(new Error(`Drill interrupted by ${name}.`));
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const name of signals) process.on(name, interrupt);
  try {
    return await drill(options, log, controller.signal);
  } finally {
    for (const name of signals) process.off(name, interrupt);
  }
}

async function drill(options, log, signal) {
  const adminPrefix = options["--admin"] ?? "sudo -u postgres";
  // Before any tool runs or any database is created: nothing may be written over.
  assertFreshPath(options["--receipt"], "receipt");
  const steps = [];
  const started = Date.now();
  const step = async (name, action) => {
    const at = Date.now();
    try {
      // Let synchronous creation finish and record ownership before handling a signal.
      await yieldToSignals();
      signal.throwIfAborted();
      const detail = await action();
      signal.throwIfAborted();
      steps.push({ step: name, seconds: Math.round((Date.now() - at) / 100) / 10, ok: true, ...detail });
      log(`ok   ${name} (${steps.at(-1).seconds}s)`);
    } catch (error) {
      steps.push({ step: name, seconds: Math.round((Date.now() - at) / 100) / 10, ok: false, error: error.message });
      log(`FAIL ${name}: ${error.message}`);
      throw error;
    }
  };

  const archive = newestDump(options["--backups"]);
  const source = sourceDatabase(run("pg_restore", ["--list", archive]));
  const target = fenceTarget(options["--target"], options["--confirm-disposable"], source);
  const role = target.slice(0, 63);
  const password = randomBytes(24).toString("hex");
  const port = options["--api-port"] ?? "4317";
  const redisName = `${target}_${randomBytes(12).toString("hex")}_redis`;
  // The throwaway credential lives in the child environment only, never in argv.
  const targetEnv = { PATH: process.env.PATH, PGHOST: "127.0.0.1", PGPORT: "5432", PGUSER: role, PGPASSWORD: password };
  const databaseUrl = `postgresql://${role}:${password}@127.0.0.1:5432/${target}`;
  let databaseCreated = false, roleCreated = false, redisAttempted = false, redisStarted = false, app = null, sandbox;

  try {
    await step("verify newest dump checksum", () => {
      const expected = parseSha256(readFileSync(`${archive}.sha256`, "utf8"));
      if (expected.filename !== basename(archive)) throw new Error("Checksum sidecar names a different file.");
      if (expected.sha256 !== digestFile(archive)) throw new Error("Dump checksum does not match its sidecar; restore refused.");
      return { archive: basename(archive), sha256: expected.sha256, bytes: statSync(archive).size };
    });

    await step("create throwaway role and database", () => {
      const existing = admin(adminPrefix, ["psql", "-X", "-At", "-c", `SELECT count(*) FROM pg_database WHERE datname = '${target}'`]).trim();
      if (existing !== "0") throw new Error("Target database already exists. Check for a previous unfinished drill before retrying.");
      admin(adminPrefix, ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1"], { input: `CREATE ROLE "${role}" LOGIN PASSWORD '${password}';\n` });
      roleCreated = true;
      admin(adminPrefix, ["createdb", "--owner", role, target]);
      databaseCreated = true;
      return { target, sourceDatabase: source };
    });

    let dumpedCounts;
    await step("count rows in the dump", () => {
      dumpedCounts = parseCopyCounts(run("pg_restore", ["--data-only", "--no-owner", "--no-privileges", "--file=-", archive]));
      return { tables: dumpedCounts.size };
    });

    await step("restore into throwaway database", () => {
      run("pg_restore", ["--no-password", "--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges", `--dbname=${target}`, archive], { env: targetEnv });
      return {};
    });

    let restoredCounts;
    await step("count rows in the restored copy", () => {
      const sql = "SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text::int FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1;";
      const output = run("psql", ["-X", "-At", "--no-password", "--dbname", target, "--command", sql], { env: targetEnv });
      restoredCounts = new Map(output.trim().split("\n").filter(Boolean).map((line) => { const [table, count] = line.split("|"); return [table, Number(count)]; }));
      const mismatches = compareCounts(restoredCounts, dumpedCounts);
      if (mismatches.length > 0) throw new Error(`Row counts differ from the dump for ${mismatches.length} table(s): ${mismatches.map((m) => m.table).join(", ")}.`);
      const proof = {};
      for (const [label, candidates] of Object.entries(proofTables)) {
        const table = candidates.find((candidate) => dumpedCounts.has(candidate));
        if (!table) throw new Error(`Dump has no table for "${label}" (looked for ${candidates.join(", ")}).`);
        proof[label] = { table, dump: dumpedCounts.get(table), restored: restoredCounts.get(table) };
      }
      return { tablesCompared: dumpedCounts.size, mismatches: 0, proof };
    });

    if (options["--skip-app"] !== "true") {
      await step("start the app against the restored copy", async () => {
        // Host networking: published bridge ports are not available on every drill host.
        const redisPort = await freePort(Number(options["--redis-port"] ?? 0));
        // No --rm: the container stays until the drill removes it and confirms that.
        const redisPassword = randomBytes(32).toString("hex");
        redisAttempted = true;
        run("docker", redisRunArgs(redisName, redisPort, redisPassword));
        redisStarted = true;
        await waitForPort(redisPort, 30_000, signal);
        if (await portInUse(port)) throw new Error("The API port is already in use by another process; pass a free --api-port.");
        // Nest loads .env and ../../.env relative to cwd. Keep both inside
        // a new empty directory, even if this checkout has live credentials.
        sandbox = mkdtempSync(join(tmpdir(), "storyboard-drill-"));
        const cwd = join(sandbox, "apps/api");
        mkdirSync(cwd, { recursive: true });
        app = spawn("node", [join(repositoryRoot, "apps/api/dist/main.js")], {
          cwd, stdio: "ignore",
          env: {
            PATH: process.env.PATH, NODE_ENV: "development", API_PORT: port, API_LISTEN_HOST: "127.0.0.1",
            ENABLE_QUEUE_WORKER: "false", BOOKING_AGENT_SCHEDULER_ENABLED: "false",
            WEB_URL: "http://localhost:3000", API_URL: `http://127.0.0.1:${port}`,
            DATABASE_URL: databaseUrl, REDIS_URL: `redis://:${redisPassword}@127.0.0.1:${redisPort}`,
            SESSION_SECRET: randomBytes(24).toString("hex")
          }
        });
        await once(app, "spawn").catch(() => { throw new Error("API failed to start."); });
        const health = await waitForHealth(port, app, 90_000, signal);
        const ready = await probeApi(port, app, "ready", 15_000, signal);
        if (ready?.name !== health.name || ready.status !== "ready" || ready.database !== true ||
            ready.redis !== true || ready.workerEnabled !== false || ready.workerRunning !== false) {
          throw new Error("API did not confirm database and Redis readiness with workers disabled.");
        }
        return { health, ready: true };
      });
    }
  } finally {
    if (app?.pid && app.exitCode === null && !app.signalCode) {
      const exited = once(app, "exit");
      app.kill("SIGTERM");
      const force = setTimeout(() => app.kill("SIGKILL"), 1500);
      await exited;
      clearTimeout(force);
    }
    const cleanup = [];
    if (redisAttempted) {
      const removed = removeThrowawayContainer(redisName, localTool, !redisStarted);
      cleanup.push({ step: "remove throwaway Redis", ...removed });
      if (removed.ok) redisAttempted = false;
    }
    if (databaseCreated) {
      const dropped = localTool(adminPrefix.split(/\s+/)[0], [...adminPrefix.split(/\s+/).slice(1), "dropdb", target], { encoding: "utf8" });
      cleanup.push({ step: "drop throwaway database", ok: dropped.status === 0, error: dropped.status === 0 ? undefined : "dropdb failed; inspect locally." });
      if (dropped.status === 0) databaseCreated = false;
    }
    if (roleCreated) {
      const dropped = localTool(adminPrefix.split(/\s+/)[0], [...adminPrefix.split(/\s+/).slice(1), "psql", "-X", "-q", "-c", `DROP ROLE IF EXISTS "${role}"`], { encoding: "utf8" });
      cleanup.push({ step: "drop throwaway role", ok: dropped.status === 0, error: dropped.status === 0 ? undefined : "DROP ROLE failed; inspect locally." });
      if (dropped.status === 0) roleCreated = false;
    }
    if (sandbox) rmSync(sandbox, { recursive: true, force: true });
    for (const entry of cleanup) {
      steps.push(entry);
      log(`${entry.ok ? "ok  " : "FAIL"} ${entry.step}`);
    }
    if (databaseCreated || roleCreated || redisAttempted) {
      throw new Error("Throwaway database, role or Redis could not be removed; remove it by hand before retrying.");
    }
  }

  signal.throwIfAborted();
  const receipt = {
    format: "storyboard_restore_drill_v1",
    finishedAt: new Date().toISOString(),
    totalSeconds: Math.round((Date.now() - started) / 100) / 10,
    liveDatabaseTouched: false,
    steps
  };
  // "wx": still refuse if something appeared at this path while the drill ran.
  writeFileSync(options["--receipt"], `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  log(`Drill passed in ${receipt.totalSeconds}s. Receipt: ${options["--receipt"]}`);
  return receipt;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runDrill(parseArguments(process.argv.slice(2)));
  } catch (error) {
    console.error(`Restore drill refused or failed: ${error.message}`);
    process.exitCode = 1;
  }
}
