import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

test("a viewer sees a note that a member or owner can approve", () => {
  const { ViewerAccessNote } = loadWebModule("../src/app/(app)/approvals/viewer-access-note.tsx");
  const html = renderToStaticMarkup(createElement(ViewerAccessNote));
  assert.match(html, /data-testid="approvals-viewer-note"/);
  assert.match(html, /view-only access/);
  assert.match(html, /member or owner can approve/);

  const approvals = readFileSync(new URL("../src/app/(app)/approvals/page.tsx", import.meta.url), "utf8");
  const quick = readFileSync(new URL("../src/app/(app)/approvals/quick/page.tsx", import.meta.url), "utf8");
  assert.match(approvals, /access\?\.role === "viewer" \? <ViewerAccessNote \/>/);
  assert.match(quick, /access\?\.role === "viewer" \? <ViewerAccessNote \/>/);
  assert.doesNotMatch(approvals, /Open approval center/);
  assert.doesNotMatch(quick, /Open approval center/);
});
