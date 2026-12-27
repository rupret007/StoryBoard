import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

test("a member with no connected accounts can download the selected band's approval month", () => {
  const { SocialClient } = loadWebModule("../src/app/(app)/social/social-client.tsx", {
    imports: {
      "@/lib/api": { scopedApiFetch: () => assert.fail, publicApiBaseUrl: () => "https://api.example.test" },
      "@storyboard/ui": { EmptyState: () => null, SurfaceCard: "section" }
    }
  });
  const page = renderToStaticMarkup(createElement(SocialClient, {
    artistId: "band-a", canManage: true, isOwner: false, showAccounts: false,
    initial: {
      artist: { id: "band-a", name: "North Wind" }, adapterMode: "mock",
      accounts: [], connections: [], events: [], posts: []
    }
  }));
  const form = page.match(/<form[^>]*action="https:\/\/api\.example\.test\/social\/export\.csv"[^>]*>.*?<\/form>/s)?.[0];
  assert.ok(form, "Social has a CSV download form");
  assert.match(form, /method="get"/);
  assert.match(form, /<input[^>]*name="artistId"[^>]*value="band-a"/);
  assert.match(form, /Approval month/);
  assert.match(form, /<input(?=[^>]*type="month")(?=[^>]*required)[^>]*name="month"/);
  assert.match(form, /<button[^>]*type="submit"[^>]*>Download CSV<\/button>/);
});
