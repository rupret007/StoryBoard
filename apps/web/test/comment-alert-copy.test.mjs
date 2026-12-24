import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const { CommentAlert } = loadWebModule("../src/app/(app)/dashboard/comment-alert.tsx", {
  imports: {
    react: { useState: value => [value, () => {}], useEffect: () => {} },
    "@/lib/api": { scopedApiFetch: () => assert.fail("Rendering a saved reminder must not fetch") }
  }
});

function reminder(artistName) {
  const reviews = [{ draftId: "one", platform: "Instagram", authorLabel: "Casey", comment: "Private source wording" }];
  return renderToStaticMarkup(CommentAlert({
    artistId: "a", ...(artistName ? { artistName } : {}), initial: { artistId: "a", reviews, truncated: false }
  }));
}

test("the Home comment alert names the band and keeps comment text off the reminder", () => {
  const named = reminder("Band A");
  assert.match(named, /Band A · Instagram reply to review/);
  assert.doesNotMatch(named, /Casey|Private source wording/);
  assert.match(reminder(), />Instagram reply to review</);
});

test("the Home comment alert marks the provider account unverified", () => {
  assert.match(reminder("Band A"), /Account unverified\./);
});
