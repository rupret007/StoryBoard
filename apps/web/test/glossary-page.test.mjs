import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

test("the glossary renders each term with its own definition", () => {
  const ui = loadWebModule("../../../packages/ui/src/page-header.tsx");
  const { default: GlossaryPage } = loadWebModule("../src/app/(app)/help/glossary/page.tsx", {
    imports: { "@storyboard/ui": ui }
  });
  const html = renderToStaticMarkup(GlossaryPage());

  assert.match(html, /<h1[^>]*>Glossary<\/h1>/);
  assert.match(html, /<dl\b[^>]*>/);
  const entries = [...html.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([^<]+)<\/dd>/g)];
  assert.deepEqual(entries.map(([, term]) => term), [
    "Pitch", "Campaign", "Approvals", "Draft-only delivery", "Lead / prospect", "Market sprint",
    "Duder", "Manager", "Setup checklist", "Band profile", "Venue vs. contact", "Press kit / EPK", "Weekly loop"
  ]);
  assert.match(entries.find(([, term]) => term === "Draft-only delivery")[2], /approved batch is executed.*creates Gmail drafts/);
  assert.match(entries.find(([, term]) => term === "Market sprint")[2], /Local booking pushes/);
});
