import test from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";

const allowed = new Set("MIT Apache-2.0 BSD-2-Clause BSD-3-Clause ISC 0BSD CC0-1.0 Unlicense BlueOak-1.0.0 Python-2.0 CC-BY-4.0".split(" "));
const read = file => JSON.parse(readFileSync(file, "utf8"));
function validate({ name, version, license }, transitive = false) {
  const id = name + "@" + version;
  // Reviewed license files for incomplete upstream metadata.
  if (id === "seq-queue@0.0.5" && !license) license = "MIT";
  if (id === "url-template@2.0.8" && license === "BSD") license = "BSD-3-Clause";
  if (transitive && id === "nodemailer@10.5.0" && license === "MIT-0") return;
  if (name === "dompurify" && license === "(MPL-2.0 OR Apache-2.0)") license = "Apache-2.0";
  for (const term of String(license).replace(/[()]/g, "").split(/ AND /))
    assert.ok(allowed.has(term), id + " disallowed license " + license);
}

test("reject copyleft, unknown, and mixed mandatory terms", () => {
  for (const license of ["AGPL-3.0", "MPL-2.0", "GPL-3.0", "LGPL-2.1", "SSPL-1.0", "MIT AND GPL-2.0", undefined])
    assert.throws(() => validate({ name: "fixture", license }), /disallowed/);
});

test("workspace declarations and installed pnpm packages use reviewed licenses", t => {
  const manifests = ["package.json", ...globSync("{apps,packages}/*/package.json")];
  const internal = new Set(manifests.map(file => read(file).name));
  for (const file of manifests) {
    const pkg = read(file);
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies })) {
      if (!internal.has(name)) validate(read(resolve(dirname(file), "node_modules", name, "package.json")));
    }
  }
  assert.doesNotMatch(readFileSync("pnpm-lock.yaml", "utf8"), /^  ['"]?axe-core@/m);
  const installed = globSync("node_modules/.pnpm/*/node_modules/{*,@*/*}/package.json");
  assert.ok(installed.length, "missing pnpm installation");
  const native = new Map([["lightningcss@1.32.0", "MPL-2.0"]]);
  for (const file of globSync("node_modules/.pnpm/{sharp@0.35.5*,lightningcss@1.32.0*}/node_modules/{sharp,lightningcss}/package.json")) {
    const parent = read(file);
    for (const [name, version] of Object.entries(parent.optionalDependencies)) {
      if (name.startsWith("lightningcss-") && version === "1.32.0") native.set(name + "@" + version, "MPL-2.0");
      if (name.startsWith("@img/sharp-libvips-") && version === "1.3.4") native.set(name + "@" + version, "LGPL-3.0-or-later");
    }
  }
  for (const file of installed) {
    if (realpathSync(file) !== resolve(file)) continue;
    const pkg = read(file);
    // Pre-R11 transitive native build tools. Never exempt direct dependencies.
    if (pkg.license && native.get(pkg.name + "@" + pkg.version) === pkg.license) {
      t.diagnostic("Pre-existing transitive license: " + pkg.name + "@" + pkg.version + " " + pkg.license);
      continue;
    }
    validate(pkg, true);
  }
});
