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

test("Money is in Menu and outside the primary navigation", () => {
  assert.ok(shared.menuGroups().some(({ links }) => links.some(({ href, label }) => href === "/money" && label === "Money")));
  assert.ok(!shared.PRIMARY_NAV.some(({ href }) => href === "/money"));
});


test("a balance squared only by the settlement is labelled Settled, not Received", () => {
  const badges = read("lib/money.ts");
  assert.match(badges, /paid: \{ label: "Received"/);
  assert.match(badges, /settled: \{ label: "Settled"/);
  assert.match(card, /DEPOSIT_BADGES\[summary\.balance\.status\]/);
  const summary = shared.showMoneySummary({
    currency: "USD",
    settled: { status: "finalized", grossMinor: 50000, merchAppliedMinor: 0, depositReceivedMinor: null },
    plan: { dealType: "guarantee", guaranteeMinor: 50000, bonusMinor: null, doorGrossMinor: null, doorSplitBasisPoints: null },
    merchGrossMinor: null, expenses: [], agentCommissionBasisPoints: null, merchHouseCutBasisPoints: null,
    deposit: { dueMinor: null, dueAt: null, receivedMinor: null, receivedAt: null },
    balance: { dueAt: null, receivedMinor: null, receivedAt: null },
    showDate: null
  }, new Date("2026-12-14T12:00:00.000Z"));
  assert.equal(summary.balance.status, "settled");
});

test("viewers get no per-show Money section, matching the Money page", () => {
  const page = read("app/(app)/operations/events/[id]/page.tsx");
  assert.match(page, /role === "owner" \|\| role === "member" \? "manage"/);
  assert.match(page, /data\.event\.type === "gig" && accessState === "manage"\s*\? await serverApiFetch<ShowMoneyResponse>/);
  assert.match(moneyPage, /Profit totals are for band members/);
});

test("a failed money load is stated, never drawn as zeros", () => {
  assert.match(read("app/(app)/operations/events/[id]/page.tsx"), /Money for this show could not be loaded/);
  assert.match(moneyPage, /Money could not be loaded/);
});

test("a payment saved under Settle up reloads the readiness box and Money checkpoint on the same page", () => {
  const save = card.slice(card.indexOf("async function run("), card.indexOf("const patch ="));
  assert.match(save, /setMessage\(done\);[\s\S]*router\.refresh\(\);[\s\S]*\} catch/);
});
