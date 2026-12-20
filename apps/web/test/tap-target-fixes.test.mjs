import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the Today 'Open tasks' link is a 44px tap target", () => {
  const source = read("../src/app/(app)/dashboard/page.tsx");
  const link = source.match(/href="\/tasks"\s+className="([^"]*)"\s*>\s*Open tasks/);
  assert.ok(link, "Open tasks link not found");
  assert.match(link[1], /\bmin-h-11\b/);
});

test("the pitch version summaries are 44px tap targets", () => {
  const source = read("../src/app/(app)/booking-campaigns/pitch-templates.tsx");
  const summary = source.match(/<summary className="([^"]*)">[^\n]*No saved versions/);
  assert.ok(summary, "pitch version summary not found");
  assert.match(summary[1], /\bmin-h-11\b/);
});

test("the Grok Bot briefing summary is a 44px tap target", () => {
  const source = read("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx");
  const summary = source.match(/<summary className="([^"]*)">Briefing for Grok Bot<\/summary>/);
  assert.ok(summary, "briefing summary not found");
  assert.match(summary[1], /\bmin-h-11\b/);
});

test("the app ships a favicon.ico and an SVG icon using only design tokens", () => {
  const ico = readFileSync(new URL("../src/app/favicon.ico", import.meta.url));
  assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0]);
  const colors = new Set(read("../src/app/icon.svg").match(/#[0-9a-fA-F]{3,8}\b/g));
  assert.deepEqual([...colors].sort(), ["#090b10", "#131722", "#22d3ee", "#a78bfa"]);
});
