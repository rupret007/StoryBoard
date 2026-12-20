import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shell = readFileSync(join(root, "src/components/app-shell.tsx"), "utf8");

test("the palette is the only shell command surface and stays inside the Stage Mode gate", () => {
  assert.doesNotMatch(shell, /CommandDock|CommandBar|workspace-command-panel/);
  assert.match(shell, /<MobileChromeGate>[\s\S]*<CommandPalette[\s\S]*<\/MobileChromeGate>/);
  assert.match(shell, /canAsk=\{Boolean\(artistId\) && \(membershipRole === "owner" \|\| membershipRole === "member"\)\}/);
});

test("Settings owns both status strips for the active band and only owners can connect", () => {
  assert.doesNotMatch(shell, /WorkflowNotificationsStrip|IntegrationStatusStrip/);
  const settings = readFileSync(join(root, "src/app/(app)/settings/page.tsx"), "utf8");
  assert.match(settings, /<WorkflowNotificationsStrip artistId=\{activeArtistId\} \/>/);
  assert.match(settings, /<IntegrationStatusStrip artistId=\{activeArtistId\} canConnectGoogle=\{isOwner\} \/>/);
});
