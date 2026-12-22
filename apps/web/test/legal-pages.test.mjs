import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const privacy = readFileSync(new URL("../src/app/(public)/privacy/page.tsx", import.meta.url), "utf8");
const terms = readFileSync(new URL("../src/app/(public)/terms/page.tsx", import.meta.url), "utf8");

const notice = readFileSync(new URL("../src/components/landing/social-publishing-notice.tsx", import.meta.url), "utf8");

test("privacy and terms stay generic, honest, and free of em dashes", () => {
  for (const source of [privacy, terms, notice]) {
    assert.doesNotMatch(source, /—/);
    assert.doesNotMatch(source, /Stalemate|Rad Dad/);
  }
  for (const source of [privacy, terms]) {
    assert.match(source, /BandDuder|BRAND_NAME/);
    assert.match(source, /<SocialPublishingNotice \/>/);
  }
  assert.match(privacy, /14 days/);
  assert.match(privacy, /ZIP of CSV files/);
  assert.match(terms, /does not auto-send those items/);
  assert.match(terms, /settlement notes require human approval before delivery/);
  assert.match(terms, /simulate pitches and replies without individual approval/);
  assert.match(terms, /create, confirm or release holds/);
  assert.match(privacy, /Connecting an account alone does not authorize automatic posting/);
  assert.match(notice, /Approve first is the default/);
  assert.match(notice, /band owner enables Auto within rules/);
  assert.match(notice, /without another approval/);
  assert.match(notice, /pause automatic posting/);
  assert.match(terms, /does not move money/);
});
