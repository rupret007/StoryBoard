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
      if (name === "@storyboard/ui") return { Badge: "span", PageHeader: ({ actions }) => actions, SurfaceCard: "section" };
      if (name === "next/link") return { default: "a" };
      return require(name);
    }
  });
  return renderToStaticMarkup(await exports.default());
}

const incomplete = {
  completed: 0,
  total: 6,
  nextStepId: "profile",
  steps: [
    ["profile", "Booking profile", "Save your profile.", "/band"],
    ["members", "Active band member", "Add a name in Manager.", "/band"],
    ["press_kit", "Press kit or live video", "Save a press kit URL.", "/band"],
    ["venues", "Three venues", "Use Add venue.", "/venues#add-venue"],
    ["templates", "First-pitch template", "Save a reusable email body.", "/booking-campaigns#first-pitch-template"],
    ["first_campaign", "First pitch campaign", "Choose Create campaign.", "/booking-campaigns#new-campaign"],
    ["team", "Teammate invite", "Use Team to invite someone.", "/team"]
  ].map(([id, title, detail, href]) => ({ id, title, detail, href, done: false }))
};

test("all required steps can be complete while the separate optional invite is still to do", async () => {
  const steps = incomplete.steps.map((step) => ({
    ...step,
    done: step.id !== "team",
    detail: step.id !== "team" ? "Ready." : step.detail,
    href: step.id === "press_kit" ? "/band/epk" : step.href
  }));
  const html = await renderSetup({ ...incomplete, completed: 6, nextStepId: null, steps, canManage: true, isOwner: true });
  assert.match(html, /6 of 6 required steps complete/);
  assert.match(html, /<progress[^>]*value="6"[^>]*max="6"/);
  assert.match(html, /<h2[^>]*>Setup complete<\/h2>/);
  assert.match(html, /qualify a prospect in Find venues &amp; shows, add them to the campaign, and link a contact with an email before preparing pitches/);
  assert.match(html, /href="\/booking-campaigns"[^>]*>Open pitch campaigns/);
  assert.match(html, /href="\/band\/epk"[^>]*>Preview press kit/);
  assert.match(html, /<\/ol><section aria-labelledby="setup-optional"[^>]*>.*Teammate invite.*To do/);
});

test("Get started links to the glossary even when setup status is unavailable", async () => {
  const html = await renderSetup(null);
  assert.match(html, /href="\/help\/glossary"[^>]*>Glossary<\/a>/);
});

test("viewers see who can complete each step and get read-only links", async () => {
  const html = await renderSetup({ ...incomplete, canManage: false, isOwner: false });
  assert.equal([...html.matchAll(/An owner or member can complete this step\./g)].length, 5);
  assert.equal([...html.matchAll(/Only an owner can complete this step\./g)].length, 2);
  assert.match(html, /href="\/band"[^>]*>View booking profile/);
  assert.match(html, /href="\/band"[^>]*>View Manager/);
  assert.match(html, /href="\/venues"[^>]*>View venues/);
  assert.match(html, /href="\/booking-campaigns"[^>]*>View pitch campaigns/);
  assert.doesNotMatch(html, /Save your profile|Add a name in Manager|Save a press kit URL|Use Add venue|Save a reusable email body|Choose Create campaign|Use Team to invite/);
  assert.doesNotMatch(html, /#add-venue|#new-campaign|#first-pitch-template|href="\/team"/);
});

test("members get links to the forms they can use and owner guidance for templates and invites", async () => {
  const html = await renderSetup({ ...incomplete, canManage: true, isOwner: false });
  assert.match(html, /href="\/band"[^>]*>Edit booking profile/);
  assert.match(html, /href="\/band"[^>]*>Open lineup setup/);
  assert.match(html, /href="\/venues#add-venue"/);
  assert.match(html, /href="\/booking-campaigns#new-campaign"/);
  assert.match(html, /First-pitch template<\/h2>.*?Only an owner can complete this step\.<\/p>/);
  assert.match(html, /Teammate invite<\/h3>.*?Only an owner can complete this step\.<\/p>/);
  assert.doesNotMatch(html, /#first-pitch-template|href="\/team"|Save a reusable email body|Use Team to invite/);
});

test("owners get direct links and instructions for the template and invite forms", async () => {
  const html = await renderSetup({ ...incomplete, canManage: true, isOwner: true });
  assert.match(html, /Save a reusable email body/);
  assert.match(html, /href="\/booking-campaigns#first-pitch-template"[^>]*>Edit pitch template/);
  assert.match(html, /Use Team to invite someone/);
  assert.match(html, /href="\/team"[^>]*>Manage invites/);
});
