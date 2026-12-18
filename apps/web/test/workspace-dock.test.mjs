import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shell = readFileSync(join(root, "src/components/app-shell.tsx"), "utf8");

function block(source, testId) {
  const start = source.indexOf(`data-testid="${testId}"`);
  assert.ok(start !== -1, `${testId} exists`);
  const open = source.lastIndexOf("<div", start);
  let depth = 0;
  const tag = /<div\b|<\/div>/g;
  tag.lastIndex = open;
  for (let match = tag.exec(source); match; match = tag.exec(source)) {
    depth += match[0] === "</div>" ? -1 : 1;
    if (depth === 0) return source.slice(open, match.index + match[0].length);
  }
  throw new Error(`${testId} is not closed`);
}

test("the pinned desktop dock holds only the command bar", () => {
  const dock = block(shell, "workspace-command-panel");
  assert.match(dock, /lg:sticky lg:bottom-0/);
  assert.match(dock, /<CommandDock\b/);
  assert.doesNotMatch(dock, /WorkflowNotificationsStrip|IntegrationStatusStrip/);
  const command = readFileSync(join(root, "src/components/command-dock.tsx"), "utf8");
  assert.match(command, /<CommandBar\b/);
  assert.match(command, /title="Command"/);
});

test("workflow and integration strips scroll with the page, before the dock", () => {
  const strips = block(shell, "workspace-status-strips");
  assert.match(strips, /<WorkflowNotificationsStrip artistId=\{artistId\} \/>/);
  assert.match(strips, /<IntegrationStatusStrip artistId=\{artistId\} canConnectGoogle=\{showTeamLink === true\} \/>/);
  assert.doesNotMatch(strips, /sticky|fixed/);
  assert.ok(shell.indexOf('data-testid="workspace-status-strips"') < shell.indexOf('data-testid="workspace-command-panel"'));
  assert.ok(shell.indexOf("</main>") < shell.indexOf('data-testid="workspace-status-strips"'));
});
