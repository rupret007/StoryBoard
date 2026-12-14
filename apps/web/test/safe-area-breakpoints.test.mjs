import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const read = (p) => readFileSync(join(src, p), "utf8");

// Tailwind lg is @media (min-width: 64rem). The phone test must be its exact
// complement, otherwise widths between 1023px and 1024px match neither side.
// It is the negation in JS of the lg query, which older Safari supports.

test("phone media queries are the exact complement of Tailwind lg", () => {
  for (const file of ["components/band-tab-bar.tsx", "components/mobile/BottomSheet.tsx"]) {
    assert.match(read(file), /matchMedia\("\(min-width: 64rem\)"\)/, file);
    assert.match(read(file), /setPhone\(!query\.matches\)/, file);
  }
  assert.match(read("components/ask-manager-drawer.tsx"), /hidden lg:contents/);
});

test("no source file uses a 1023px max-width query or a not() media query", () => {
  for (const file of ["components/band-tab-bar.tsx", "components/mobile/BottomSheet.tsx", "components/app-sidebar.tsx"]) {
    assert.doesNotMatch(read(file), /max-width:\s*1023px/, file);
    assert.doesNotMatch(read(file), /\(not \(/, file);
  }
});

test("phone chrome pads for the device safe areas", () => {
  assert.match(read("components/band-tab-bar.tsx"), /pb-\[env\(safe-area-inset-bottom\)\]/);
  assert.match(read("components/app-shell.tsx"), /pb-\[calc\(9rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(read("components/app-shell.tsx"), /pb-\[calc\(5rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(read("components/app-sidebar.tsx"), /pt-\[max\(0\.5rem,env\(safe-area-inset-top\)\)\]/);
  assert.match(read("app/layout.tsx"), /viewportFit: "cover"/);
});

test("the Ask Manager drawer pads for all four safe-area insets", () => {
  const drawer = read("components/ask-manager-drawer.tsx");
  for (const side of ["top", "bottom", "left", "right"]) {
    assert.ok(drawer.includes("[max(1rem,env(safe-area-inset-" + side + "))]"), side);
  }
});
