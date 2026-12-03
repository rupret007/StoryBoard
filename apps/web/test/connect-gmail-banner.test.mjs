import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, "src", file), "utf8");

test("connect gmail banner links to the per-band authorize route and hides once connected", () => {
  const banner = read("components/connect-gmail-banner.tsx");
  assert.match(banner, /\/integrations\/google\/authorize\?artistId=\$\{encodeURIComponent\(artistId\)\}/);
  assert.match(banner, /if \(connected !== false\) return null;/);
  assert.match(banner, /min-h-11/, "tap target must be at least 44px on phones");
});

test("app layout shows the connect gmail banner to owners only, above page content", () => {
  const layout = read("app/(app)/layout.tsx");
  assert.match(layout, /\{showTeamLink \? <ConnectGmailBanner artistId=\{activeArtistId\}/);
  assert.ok(layout.indexOf("<ConnectGmailBanner") < layout.indexOf("{children}"));
});
