import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { timeOffSummary } from "@storyboard/shared";

const require = createRequire(import.meta.url);
const operations = new URL("../src/app/(app)/operations/", import.meta.url);
function loadTsx(url, imports = {}) {
  const { outputText } = ts.transpileModule(readFileSync(url, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, (name) => imports[name] ?? require(name));
  return exports;
}

const warning = loadTsx(new URL("conflict-warning.tsx", operations));
const ui = loadTsx(new URL("../../../packages/ui/src/surface-card.tsx", import.meta.url));
const { TimeOff } = loadTsx(new URL("time-off.tsx", operations), {
  "@storyboard/ui": ui, "./conflict-warning": warning
});
const block = { id: "block-1", bandMemberId: "player-1", memberName: "Example Player", startsOn: "2032-06-05", endsOn: "2032-06-07", note: "Example vacation" };
const card = (rows, props = {}) => renderToStaticMarkup(createElement(TimeOff, { rows, rules: [], members: [], ...props }));

test("time off shows its empty state and lists saved ranges by member", () => {
  assert.match(card([]), /No one has blocked any dates\. Add vacations or work trips so shows aren&#x27;t booked on them\./);
  const html = card([block]);
  assert.match(html, /id="time-off"/);
  assert.match(html, /<h3[^>]*>Example Player<\/h3>/);
  assert.match(html, /2032-06-05 – 2032-06-07 · Example vacation/);
  assert.doesNotMatch(html, /<button/);
  const linked = card([block], { canManage: true, ownMemberId: block.bandMemberId,
    members: [{ id: "player-2", name: "Example Teammate" }, { id: block.bandMemberId, name: block.memberName }] });
  assert.match(linked, /My time off/);
  assert.match(linked, /value="player-1" selected="">Example Player/);
});

test("conflict status renders each unavailable member and stays hidden with no conflicts", () => {
  const render = (conflicts) => renderToStaticMarkup(createElement(warning.ConflictWarning, { conflicts }));
  assert.equal(render([]), "");
  assert.match(render([{ ...block, source: "blocked_date" }]), /role="status".*Conflict: Example Player is unavailable \(2032-06-05 – 2032-06-07\)/);
  assert.match(render([{ ...block, source: "event_response", startsOn: null, endsOn: null }]), /unavailable \(event response\)/);
  assert.match(render([{ ...block, source: "time_off", recurring: true, summary: "Every Tuesday" }]), /Example Player — away \(every Tuesday\)/);
});

test("recurring summaries retain weekday capitalization and format monthly ordinals", () => {
  const weekly = timeOffSummary({ frequency: "weekly", weekday: 2 });
  assert.equal(weekly, "Every Tuesday");
  assert.equal(warning.recurringConflictLabel("Example Player", weekly), "Example Player — away (every Tuesday)");
  assert.deepEqual([1, 2, 3, 11, 12, 13, 21, 31].map((dayOfMonth) => timeOffSummary({ frequency: "monthly", dayOfMonth })),
    ["1st", "2nd", "3rd", "11th", "12th", "13th", "21st", "31st"].map((day) => `Monthly on the ${day}`));
});
