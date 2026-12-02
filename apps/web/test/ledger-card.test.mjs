import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule, mountComponent } from "./component-harness.mjs";

test("ledger renders member balances, export and role-appropriate controls", async () => {
  let harness;
  const effects = [];
  const rows = [
    { bandMemberId: "test-member-a", name: "Test Member A", active: true, earnedMinor: 12550, paidMinor: 2545, balanceMinor: 10005 },
    { bandMemberId: "test-member-b", name: "Test Member B", active: false, earnedMinor: 0, paidMinor: 200, balanceMinor: -200 }
  ];
  const { LedgerCard, formatLedgerMoney } = loadWebModule("../src/app/(app)/operations/ledger-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "div" },
      "@/lib/api": {
        apiFetch: async (path, { artistId }) => { assert.equal(artistId, "test-band"); assert.equal(path, "/ledger/members"); return rows; },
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
  await new Promise(setImmediate);
  const html = renderToStaticMarkup(harness.render(props));
  assert.match(html, /\$125\.50.*\$25\.45.*\$100\.05.*Band owes member/);
  assert.match(html, /Inactive.*-\$2\.00.*Member owes band/);
  assert.match(html, /https:\/\/example\.com\/ledger\/export\.csv\?currency=USD&amp;artistId=test-band/);
  assert.match(html, /<label[^>]*for="ledger-member">Member<\/label><select[^>]*id="ledger-member"/);
  assert.doesNotMatch(renderToStaticMarkup(harness.render({ ...props, canManage: false })), /Record payment/);
  assert.equal(formatLedgerMoney(0), "$0.00");
  assert.equal(formatLedgerMoney(-123456), "-$1,234.56");
});
