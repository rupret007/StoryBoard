import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

test("a Bandmate sees who can approve each kind of request", () => {
  const { ViewerAccessNote } = loadWebModule("../src/app/(app)/approvals/viewer-access-note.tsx");
  const html = renderToStaticMarkup(createElement(ViewerAccessNote));
  assert.match(html, /data-testid="approvals-viewer-note"/);
  assert.match(html, /view-only access/);
  assert.match(html, /Only an Admin can approve social posts/);
  assert.match(html, /An Admin or Manager can approve booking requests/);
  assert.doesNotMatch(html, /member or owner/);

  const approvals = readFileSync(new URL("../src/app/(app)/approvals/page.tsx", import.meta.url), "utf8");
  const quick = readFileSync(new URL("../src/app/(app)/approvals/quick/page.tsx", import.meta.url), "utf8");
  assert.match(approvals, /access\?\.role === "viewer" \? <ViewerAccessNote \/>/);
  assert.match(quick, /access\?\.role === "viewer" \? <ViewerAccessNote \/>/);
  assert.doesNotMatch(approvals, /Open approval center/);
  assert.doesNotMatch(quick, /Open approval center/);
});

for (const [route, client, moduleName] of [
  ["page.tsx", "./approvals-client", "approvals-client.tsx"],
  ["quick/page.tsx", "./quick-queue", "quick/quick-queue.tsx"]
]) {
  test(`${route} tells a Bandmate only an Admin can approve a waiting social post`, async () => {
    const queue = {
      observedAt: "2026-12-05T18:00:00.000Z",
      capabilities: { canDecide: false, canExecute: false, canReconcile: false },
      counts: { pendingDecision: 1, attentionTotal: 1, needsReconciliation: 0, readyToExecute: 0, executionInProgress: 0, reconciled: 0 },
      pendingDecision: [{
        id: "post-1", title: "Friday show announcement", actionType: "social_post_batch",
        status: "pending", createdAt: "2026-12-05T17:00:00.000Z", payload: {},
        capabilities: { canApprove: false, canReject: false }, reconciliations: []
      }],
      readyToExecute: [], executionInProgress: [], needsReconciliation: [], reconciled: [], approvedNotExecutable: []
    };
    const imports = {
      "@storyboard/ui": { PageHeader: ({ title, description }) => createElement("header", null, title, description), Badge: "span", SurfaceCard: ({ children }) => createElement("section", null, children) },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({}) },
      "@/lib/api-server": {
        serverBandAccess: async () => ({ artistId: "band", role: "viewer", isOwner: false, canManage: false }),
        serverApiFetch: async () => queue
      }
    };
    const root = "../src/app/(app)/approvals/";
    const { default: Page } = loadWebModule(root + route, {
      imports: { ...imports, [client]: loadWebModule(root + moduleName, { imports }) }
    });
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    const copy = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(copy, /Friday show announcement/);
    assert.doesNotMatch(copy, /waiting on you|approve what should go ahead/i);
    assert.doesNotMatch(copy, /\b(member|owner)\b/i);
    assert.match(copy, /Bandmate.*view-only access/);
    assert.match(copy, /Only an Admin can approve social posts/);
    assert.doesNotMatch(html, />Approve<|>Not this one</);
  });
}
