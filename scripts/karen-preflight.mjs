#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEP_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const SECTION_RE = /^(\s*)"(dependencies|devDependencies|optionalDependencies|peerDependencies)"\s*:/;
const DEP_LINE_RE = /^(\s*)"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"\s*,?\s*$/;
const SKIP_RE = /\btest\.fixme\b|\.skip\b|\.only\b/;
const REF_RE = /^[A-Za-z0-9._/^~-]+$/;

function isMigration(file) {
  return file.split("/").includes("migrations");
}

function isEnvFile(file) {
  const base = file.slice(file.lastIndexOf("/") + 1);
  return base === ".env" || base.startsWith(".env.");
}

function isWorkflow(file) {
  return file.startsWith(".github/workflows/") && file.length > ".github/workflows/".length;
}

function isPackageJson(file) {
  return file === "package.json" || file.endsWith("/package.json");
}

function isTestPath(file) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) || /(?:^|\/)e2e\//.test(file);
}

function pathsFromGitHeader(line) {
  const match = line.match(/^diff --git (?:"a\/(.+)"|a\/(\S+)) (?:"b\/(.+)"|b\/(\S+))$/);
  if (!match) return [];
  const from = match[1] || match[2];
  const to = match[3] || match[4];
  return from === to ? [to] : [from, to];
}

function classify(file, buckets) {
  if (buckets.files.includes(file)) return;
  buckets.files.push(file);
  if (isMigration(file)) buckets.migrations.push(file);
  if (isEnvFile(file)) buckets.envFiles.push(file);
  if (isWorkflow(file)) buckets.workflows.push(file);
  if (isPackageJson(file)) buckets.packageJsonFiles.push(file);
}

function readDependencyEntries(source) {
  if (!source || !source.trim()) return [];
  let json;
  try {
    json = JSON.parse(source);
  } catch {
    return null;
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return [];
  const entries = [];
  for (const section of DEP_SECTIONS) {
    const block = json[section];
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    for (const [name, version] of Object.entries(block)) {
      if (typeof version === "string" && name) entries.push({ section, name, version });
    }
  }
  return entries;
}

export function findNewDependencies(beforeSource, afterSource) {
  const before = readDependencyEntries(beforeSource);
  const after = readDependencyEntries(afterSource);
  if (before === null || after === null) return null;
  const previous = new Set(before.map((entry) => entry.name));
  const seen = new Set();
  const added = [];
  for (const entry of after) {
    if (previous.has(entry.name) || seen.has(entry.name)) continue;
    seen.add(entry.name);
    added.push(entry);
  }
  return added;
}

function dependencyKey(file, name) {
  return `${file}\0${name}`;
}

/**
 * Read a unified diff and report ship-gate facts: sensitive paths, newly
 * added focused-test skips, and dependency names introduced in package.json.
 * Pass `packageSources` (before/after text keyed by path) when a hunk does
 * not include the dependency section header; readable JSON replaces the
 * line-level dependency guess for that file.
 */
export function scanDiff(diffText, options = {}) {
  const scan = {
    files: [],
    migrations: [],
    envFiles: [],
    workflows: [],
    packageJsonFiles: [],
    skippedTests: [],
    newDependencies: [],
  };
  const removedDependencies = new Set();
  const addedDependencies = [];
  let file = null;
  let section = null;
  let sectionIndent = null;
  let newLine = null;

  function observeSection(body) {
    const header = body.match(SECTION_RE);
    if (header) {
      section = header[2];
      sectionIndent = header[1].length;
      return;
    }
    if (section === null) return;
    const close = body.match(/^(\s*)\}/);
    if (close && close[1].length <= sectionIndent) {
      section = null;
      sectionIndent = null;
    }
  }

  for (const line of diffText.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = null;
      section = null;
      sectionIndent = null;
      newLine = null;
      for (const path of pathsFromGitHeader(line)) {
        classify(path, scan);
        file = path;
      }
      continue;
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("index ") ||
      line.startsWith("new file") ||
      line.startsWith("deleted file") ||
      line.startsWith("old mode") ||
      line.startsWith("new mode") ||
      line.startsWith("similarity ") ||
      line.startsWith("rename ") ||
      line.startsWith("copy ") ||
      line.startsWith("Binary ") ||
      line.startsWith("\\ ")
    ) {
      continue;
    }
    if (!file || (line[0] !== "+" && line[0] !== "-" && line[0] !== " ")) continue;

    const prefix = line[0];
    const body = line.slice(1);
    const lineNumber = prefix === "-" ? null : newLine;
    if (prefix !== "-") newLine = newLine === null ? null : newLine + 1;

    observeSection(body);
    if (prefix === "+" && isTestPath(file) && SKIP_RE.test(body)) {
      scan.skippedTests.push({ file, line: lineNumber, text: body.trim() });
    }
    if ((prefix === "+" || prefix === "-") && isPackageJson(file) && section && DEP_LINE_RE.test(body)) {
      const match = body.match(DEP_LINE_RE);
      const record = { file, section, name: match[2], version: match[3] };
      if (prefix === "-") removedDependencies.add(dependencyKey(file, record.name));
      else addedDependencies.push(record);
    }
  }

  const seenDependencies = new Set();
  for (const dependency of addedDependencies) {
    const key = dependencyKey(dependency.file, dependency.name);
    if (removedDependencies.has(key) || seenDependencies.has(key)) continue;
    seenDependencies.add(key);
    scan.newDependencies.push(dependency);
  }

  if (options.packageSources) {
    const resolved = [];
    for (const packageFile of scan.packageJsonFiles) {
      const sources = options.packageSources[packageFile];
      const fromJson = sources
        ? findNewDependencies(sources.before ?? "", sources.after ?? "")
        : null;
      if (!sources || fromJson === null) {
        resolved.push(...scan.newDependencies.filter((entry) => entry.file === packageFile));
        continue;
      }
      for (const entry of fromJson) resolved.push({ file: packageFile, ...entry });
    }
    scan.newDependencies = resolved;
  }

  return scan;
}

function formatList(items, render) {
  if (items.length === 0) return "none";
  const shown = items.slice(0, 8).map(render);
  const extra = items.length - shown.length;
  return extra > 0 ? `${shown.join(", ")} (+${extra} more)` : shown.join(", ");
}

export function formatShipGate({ head, base, shortstat, scan }) {
  const lines = [
    "StoryBoard ship gate",
    `HEAD ${head}`,
    `base ${base}`,
    `diff ${shortstat || "0 files changed"}`,
    `migrations ${formatList(scan.migrations, (file) => file)}`,
    `env ${formatList(scan.envFiles, (file) => file)}`,
    `workflows ${formatList(scan.workflows, (file) => file)}`,
    `package.json ${formatList(scan.packageJsonFiles, (file) => file)}`,
    `added test.fixme/.skip/.only ${formatList(scan.skippedTests, (item) => item.line ? `${item.file}:${item.line}: ${item.text}` : `${item.file}: ${item.text}`)}`,
    `new dependencies ${formatList(scan.newDependencies, (item) => `${item.file}: ${item.name}@${item.version} (${item.section})`)}`,
  ];
  const visible = lines.length > 15
    ? lines.slice(0, 14).concat(`… ${lines.length - 14} more lines omitted`)
    : lines;
  return `${visible.join("\n")}\n`;
}

function git(args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    const detail = (error.stderr || error.message || "git failed").toString().trim();
    throw new Error(detail.split("\n")[0]);
  }
}

function showFile(rev, file) {
  try {
    return execFileSync("git", ["show", `${rev}:${file}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch {
    return "";
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help") || args.length > 1) {
    process.stderr.write("Usage: node scripts/karen-preflight.mjs [baseRef]\n");
    process.exit(args.length > 1 ? 1 : 0);
  }
  const base = args[0] || "origin/main";
  if (!REF_RE.test(base)) {
    process.stderr.write("karen-preflight: invalid base ref\n");
    process.exit(1);
  }
  let head;
  let mergeBase;
  let diff;
  let shortstat;
  try {
    head = git(["rev-parse", "HEAD"]).trim();
    mergeBase = git(["merge-base", base, "HEAD"]).trim();
    diff = git(["diff", "--unified=0", `${mergeBase}..HEAD`]);
    shortstat = git(["diff", "--shortstat", `${mergeBase}..HEAD`]).trim();
  } catch (error) {
    process.stderr.write(`karen-preflight: ${error.message}\n`);
    process.exit(1);
  }
  const preliminary = scanDiff(diff);
  const packageSources = {};
  for (const file of preliminary.packageJsonFiles) {
    packageSources[file] = {
      before: showFile(mergeBase, file),
      after: showFile("HEAD", file),
    };
  }
  const scan = scanDiff(diff, { packageSources });
  process.stdout.write(formatShipGate({ head, base, shortstat, scan }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
