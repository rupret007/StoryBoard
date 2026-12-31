import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import * as shared from "@storyboard/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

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

function renderDeposit(deposit, currencyReviewMessage = null) {
  const { ShowMoneyCard } = loadWebModule("../src/app/(app)/operations/events/[id]/show-money-card.tsx", {
    imports: {
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@storyboard/ui": { Badge: "span", SurfaceCard: "section" },
      "../../merch-cards": { MerchSales: () => null },
      "../../payouts-card": {},
      "../../settlement-sheet-card": {}
    }
  });
  const initial = {
    currencyReviewMessage, event: { id: "show" }, plan: {}, expenses: [], payouts: { payouts: [] },
    summary: {
      currency: "USD", missing: [],
      deposit: { status: "overdue", separateDates: true, dueMinor: 5000, outstandingMinor: 5000, receivedMinor: 0, dueOn: "2026-12-08", overdueMinor: null, ...deposit },
      balance: { status: "due", dueMinor: 92500, receivedMinor: 0 }
    }
  };
  const html = renderToStaticMarkup(createElement(ShowMoneyCard, { artistId: "band", canManage: true, initial, merch: null }));
  const receipt = html.match(/<form[^>]+aria-label="Record deposit".*?<\/form>/)?.[0];
  return { html, receipt };
}

test("Settle up prefills only the two overdue deposits and leaves the later $20 out", () => {
  const { receipt } = renderDeposit({ dueMinor: 17000, outstandingMinor: 17000, overdueMinor: 15000 });
  assert.match(receipt, /name="amount"[^>]*value="150\.00"/);
});

test("Settle up labels an overdue date with no amount as past due", () => {
  const { html, receipt } = renderDeposit();
  assert.match(receipt, /name="amount"[^>]*value=""/, "a future amount must not prefill the overdue receipt");
  assert.match(html, /Deposit was due 2026-12-08\. Amount not recorded\./);
  assert.doesNotMatch(html, /Next deposit due|\$50\.00 overdue/);
});

test("Settle up shows which accepted currencies were left out", () => {
  const { html } = renderDeposit({}, "These USD totals exclude deals in EUR.");
  assert.match(html, /These USD totals exclude deals in EUR\./);
});
