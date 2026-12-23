import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const { whoWePitchedRows, WhoWePitched } = loadWebModule("../src/app/(app)/dashboard/who-we-pitched.tsx", {
  imports: {
    "@storyboard/ui": { SurfaceCard: "section" },
    "next/link": { default: "a" }
  }
});

const recipient = (id, status, when) => ({
  id,
  status,
  prospect: { name: id, city: "Austin" },
  updatedAt: when
});

test("pitch rows sort newest first and skip venues that were not pitched", () => {
  const rows = whoWePitchedRows([
    {
      id: "older",
      name: "Older campaign",
      updatedAt: "2026-01-01T00:00:00.000Z",
      recipients: [recipient("Hall", "sent", "2026-01-02T00:00:00.000Z"), recipient("Skip", "ready", "2026-12-01T00:00:00.000Z")]
    },
    {
      id: "newer",
      name: "Newer campaign",
      updatedAt: "2026-06-01T00:00:00.000Z",
      recipients: [recipient("Room", "replied", "2026-06-02T00:00:00.000Z")]
    }
  ]);
  assert.deepEqual(rows.map((row) => row.name), ["Room", "Hall"]);
  assert.equal(rows[0].status, "They replied");
});

test("a missing band is not described as having no pitches", () => {
  const html = renderToStaticMarkup(createElement(WhoWePitched, { campaigns: null, loadError: false, bandKnown: false }));
  assert.match(html, /could not be checked/);
  assert.doesNotMatch(html, /No pitches yet/);
  const empty = renderToStaticMarkup(createElement(WhoWePitched, { campaigns: [], loadError: false, bandKnown: true }));
  assert.match(empty, /No pitches yet/);
});

test("Home labels only receipt-backed pitches as sent and links to the exact recipient", () => {
  for (const [sendEvidence, status] of [
    ["verified", "Sent"], ["simulation", "Test only"], ["unconfirmed", "Check Sent"], [undefined, "Check Sent"]
  ]) {
    const [row] = whoWePitchedRows([{ id: "spring", name: "March support", recipients: [
      { ...recipient("hall", "sent", "2026-12-10T13:00Z"), sendEvidence }
    ] }]);
    assert.equal(row.status, status);
    assert.equal(row.href, "/booking?tab=campaigns#campaign-recipient-hall");
  }
});
