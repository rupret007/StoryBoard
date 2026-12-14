import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const read = (p) => readFileSync(join(src, p), "utf8");

// Tailwind lg is @media (min-width: 64rem). A phone query must be its exact
// complement, otherwise widths between 1023px and 1024px match neither side.
const PHONE_QUERY = "(not (min-width: 64rem))";

test("phone media queries are the exact complement of Tailwind lg", () => {
  assert.match(read("components/band-tab-bar.tsx"), /matchMedia\("\(not \(min-width: 64rem\)\)"\)/);
  assert.match(read("components/mobile/BottomSheet.tsx"), /matchMedia\("\(not \(min-width: 64rem\)\)"\)/);
  assert.match(read("components/ask-manager-drawer.tsx"), /hidden lg:contents/);
});

test("no source file uses a 1023px max-width query", () => {
  for (const file of ["components/band-tab-bar.tsx", "components/mobile/BottomSheet.tsx", "components/app-sidebar.tsx"]) {
    assert.doesNotMatch(read(file), /max-width:\s*1023px/, file);
  }
  void PHONE_QUERY;
});

test("phone chrome pads for the device safe areas", () => {
  assert.match(read("components/band-tab-bar.tsx"), /pb-\[env\(safe-area-inset-bottom\)\]/);
  assert.match(read("components/app-shell.tsx"), /pb-\[calc\(9rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(read("components/app-shell.tsx"), /pb-\[calc\(5rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(read("components/app-sidebar.tsx"), /pt-\[max\(0\.5rem,env\(safe-area-inset-top\)\)\]/);
  assert.match(read("app/layout.tsx"), /viewportFit: "cover"/);
});
