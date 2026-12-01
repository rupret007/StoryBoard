import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/app/(app)/setup/page.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
}).outputText;

async function renderSetup(status) {
  const exports = {};
  runInNewContext(compiled, {
    exports,
    require(name) {
      if (name === "@/lib/setup-status") return { getSetupStatus: async () => status };
      if (name === "@storyboard/ui") return { Badge: "span", PageHeader: () => null, SurfaceCard: "section" };
      if (name === "next/link") return { default: "a" };
      return require(name);
    }
  });
  return renderToStaticMarkup(await exports.default());
}

const incomplete = {
  completed: 0,
  total: 2,
  nextStepId: "venues",
  steps: [
    { id: "venues", title: "Add three venues", done: false, detail: "Use Add venue.", href: "/venues#add-venue" },
    { id: "first_campaign", title: "Create a campaign", done: false, detail: "Choose Create campaign.", href: "/booking-campaigns#new-campaign" }
  ]
};

test("a completed checklist describes how to prepare for pitches without assuming a ready recipient", async () => {
  const steps = incomplete.steps.map((step) => ({ ...step, done: true }));
  const html = await renderSetup({ completed: 2, total: 2, nextStepId: null, steps, canManage: true });
  assert.match(html, /<h2[^>]*>Setup complete<\/h2>/);
  assert.match(html, /qualify a prospect in Find shows, add them to the campaign, and link a contact with an email before preparing pitches/);
  assert.match(html, /href="\/booking-campaigns"[^>]*>Open pitch campaigns/);
});

test("viewers get page links and learn who can add venues or create campaigns", async () => {
  const html = await renderSetup({ ...incomplete, canManage: false });
  assert.match(html, /An owner or member can add venues\./);
  assert.match(html, /An owner or member can create a draft campaign\./);
  assert.match(html, /href="\/venues"/);
  assert.match(html, /href="\/booking-campaigns"/);
  assert.doesNotMatch(html, /#add-venue|#new-campaign/);
});

test("owners and members get direct links to the setup forms", async () => {
  const html = await renderSetup({ ...incomplete, canManage: true });
  assert.match(html, /href="\/venues#add-venue"/);
  assert.match(html, /href="\/booking-campaigns#new-campaign"/);
});
