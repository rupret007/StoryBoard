import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("ledger renders member balances, export and role-appropriate controls", async () => {
  let harness;
  let currencyRequestFails = false;
  const effects = [];
  const rows = [
    { bandMemberId: "test-member-a", name: "Test Member A", active: true, earnedMinor: 12550, paidMinor: 2545, balanceMinor: 10005 },
    { bandMemberId: "test-member-b", name: "Test Member B", active: false, earnedMinor: 0, paidMinor: 200, balanceMinor: -200 }
  ];
  const { LedgerCard, ledgerMoneyFormatter } = loadWebModule("../src/app/(app)/operations/ledger-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "div" },
      "@/lib/api": {
        apiFetch: async (path, { artistId }) => {
          assert.equal(artistId, "test-band");
          if (path === "/ledger/currencies") {
            if (currencyRequestFails) throw new Error("Test request failure");
            return ["CAD", "USD"];
          }
          if (path === "/ledger/members?currency=USD") return rows;
          assert.equal(path, "/ledger/members?currency=CAD");
          return [{ ...rows[0], earnedMinor: 7000, paidMinor: 2500, balanceMinor: 4500 }];
        },
        publicApiBaseUrl: () => "https://example.com"
      },
      react: { useState: (...args) => harness.useState(...args), useEffect: (effect) => effects.push(effect) }
    },
    globals: { AbortController }
  });
  harness = mountComponent(LedgerCard);
  const props = { artistId: "test-band", canManage: true, settlements: [] };
  harness.render(props);
  effects[0]();
  effects[1]();
  await new Promise(setImmediate);
  const html = renderToStaticMarkup(harness.render(props));
  assert.match(html, /\$125\.50.*\$25\.45.*\$100\.05.*Band owes member/);
  assert.match(html, /Inactive.*-\$2\.00.*Member owes band/);
  assert.match(html, /https:\/\/example\.com\/ledger\/export\.csv\?currency=USD&amp;artistId=test-band/);
  assert.match(html, /<label[^>]*for="ledger-currency">Currency<\/label><select[^>]*id="ledger-currency"/);
  assert.match(html, /<option value="CAD">CAD<\/option>/);
  assert.match(html, /<label[^>]*for="ledger-member">Member<\/label><select[^>]*id="ledger-member"/);
  assert.doesNotMatch(renderToStaticMarkup(harness.render({ ...props, canManage: false })), /Record payment/);
  const picker = elements(harness.render(props)).find(({ props }) => props.id === "ledger-currency");
  picker.props.onChange({ currentTarget: { value: "CAD" } });
  assert.doesNotMatch(renderToStaticMarkup(harness.render(props)), /\$100\.05/);
  effects.at(-2)();
  await new Promise(setImmediate);
  const cad = renderToStaticMarkup(harness.render(props));
  assert.match(cad, /CA\$70\.00.*CA\$25\.00.*CA\$45\.00/);
  assert.match(cad, /currency=CAD&amp;artistId=test-band/);
  assert.match(cad, /Amount \(CAD\)/);

  currencyRequestFails = true;
  effects[0]();
  await new Promise(setImmediate);
  const fallback = renderToStaticMarkup(harness.render(props));
  assert.match(fallback, /Currency list unavailable\. Showing USD\./);
  assert.doesNotMatch(fallback, /<option value="CAD">/);
  assert.match(fallback, /<option value="USD" selected="">USD<\/option>/);
});

test("ledger money formatting keeps the recorded amount and uses the selected currency", () => {
  const { ledgerMoneyFormatter } = loadWebModule("../src/app/(app)/operations/ledger-card.tsx", {
    imports: { "@storyboard/ui": {}, "@/lib/api": {} }
  });
  assert.equal(ledgerMoneyFormatter("USD")(0), "$0.00");
  assert.equal(ledgerMoneyFormatter("USD")(-123456), "-$1,234.56");
  assert.equal(ledgerMoneyFormatter("CAD")(123456), "CA$1,234.56");
  assert.equal(ledgerMoneyFormatter("EUR")(123456), "€1,234.56");
  assert.equal(ledgerMoneyFormatter("JPY")(123456), "¥1,234.56");
});
