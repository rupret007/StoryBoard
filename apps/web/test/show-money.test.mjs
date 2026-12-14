import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as shared from "@storyboard/shared";

const read = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const card = read("app/(app)/operations/events/[id]/show-money-card.tsx");
const view = read("app/(app)/operations/events/[id]/invoice/invoice-view.tsx");
const invoicePage = read("app/(app)/operations/events/[id]/invoice/page.tsx");
const moneyPage = read("app/(app)/money/page.tsx");
const printCss = read("app/(app)/operations/events/[id]/invoice/invoice-print.css");

test("the invoice view copies and prints, and offers no way to send or pay", () => {
  assert.match(view, /Copy email text/);
  assert.match(view, /navigator\.clipboard\.writeText\(text\)/);
  assert.match(view, /window\.print\(\)/);
  for (const source of [view, invoicePage, card, moneyPage]) {
    assert.doesNotMatch(source, /mailto:|href="https?:|>\s*Send\b|payment link"|stripe/i);
  }
  assert.doesNotMatch(view, /apiFetch|method:|\bfetch\(/);
  assert.match(printCss, /@media print/);
});

test("money controls keep 44px targets and use design tokens only", () => {
  for (const [name, source] of Object.entries({ card, view, invoicePage, moneyPage })) {
    assert.doesNotMatch(source, /#[0-9a-fA-F]{6}\b|\[\d+px\]/, name);
    for (const tag of source.match(/<(button|select|input|textarea|summary)\b[^\n]*/g) ?? []) {
      if (tag.startsWith("<textarea")) continue;
      assert.match(tag, /min-h-11/, `${name}: ${tag}`);
    }
  }
});

test("Money is in navigation, under More on a phone", () => {
  assert.ok(shared.APP_NAV_LINKS.some((link) => link.href === "/money" && link.label === "Money"));
  assert.ok(shared.mobileNavClusterRows("more").some((link) => link.href === "/money"));
  assert.ok(!shared.mobileNavRootRows().some((row) => row.kind === "link" && row.href === "/money"));
});

test("a failed money load is stated, never drawn as zeros", () => {
  assert.match(read("app/(app)/operations/events/[id]/page.tsx"), /Money for this show could not be loaded/);
  assert.match(moneyPage, /Money could not be loaded/);
});
