import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("root typecheck rebuilds shared dist before checking dependents", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.match(pkg.scripts.typecheck, /pnpm --filter @storyboard\/shared build/);
});

function sharedDistHasModule(name) {
  const base = join(root, "packages/shared/dist", name);
  const fileModule = existsSync(`${base}.js`) && existsSync(`${base}.d.ts`);
  const directoryModule = existsSync(join(base, "index.js")) && existsSync(join(base, "index.d.ts"));
  return fileModule || directoryModule;
}

test("shared dist contains every source index re-export", () => {
  const index = readFileSync(join(root, "packages/shared/src/index.ts"), "utf8");
  const modules = [...index.matchAll(/export \* from "\.\/([^"]+)"/g)].map((match) => match[1]);
  assert.ok(modules.length > 0, "shared index must re-export modules");
  assert.ok(modules.includes("social"), "shared index re-exports the social directory module");
  const missing = modules.filter((name) => !sharedDistHasModule(name));
  assert.deepEqual(missing, [], `shared dist is stale or incomplete: ${missing.join(", ")}`);
});
