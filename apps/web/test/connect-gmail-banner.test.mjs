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
  assert.match(banner, /if \(state === null \|\| state === "connected"\) return null;/);
  assert.match(banner, /min-h-11/, "tap target must be at least 44px on phones");
});

test("app layout shows the connect gmail banner to owners only, above page content", () => {
  const layout = read("app/(app)/layout.tsx");
  assert.match(layout, /\{showTeamLink \? <ConnectGmailBanner artistId=\{activeArtistId\}/);
  assert.ok(layout.indexOf("<ConnectGmailBanner") < layout.indexOf("{children}"));
});

test("an expired or revoked Google grant shows a Reconnect prompt that says nothing was sent", () => {
  const banner = read("components/connect-gmail-banner.tsx");
  assert.match(banner, /conn\.reconnectRequired \|\| conn\.status === "reconnect_required"\) return "reconnect"/);
  assert.match(banner, /Reconnect Gmail for \{artistName\}/);
  assert.match(banner, /Google signed StoryBoard out of this mailbox/);
  assert.match(banner, /Nothing was sent\./);
  assert.match(banner, /\{reconnect \? "Reconnect Gmail" : "Connect Gmail"\}/);
});

test("the connect result notice shows once after Google returns, then clears the query", () => {
  const notice = read("components/google-connect-notice.tsx");
  assert.match(notice, /googleConnectNotice\(\{ connected: url\.searchParams\.get\("googleConnected"\), error: url\.searchParams\.get\("googleError"\) \}\)/);
  assert.match(notice, /url\.searchParams\.delete\("googleConnected"\);\s*url\.searchParams\.delete\("googleError"\);\s*window\.history\.replaceState/);
  assert.match(notice, /role=\{success \? "status" : "alert"\}/);
  assert.match(notice, /min-h-11 min-w-11/, "dismiss is a 44px tap target");
  const layout = read("app/(app)/layout.tsx");
  assert.ok(layout.indexOf("<GoogleConnectNoticeBanner />") < layout.indexOf("<ConnectGmailBanner"), "result shows above the connect prompt");
});
