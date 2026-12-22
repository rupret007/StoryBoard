import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import { elements, loadWebModule } from "./component-harness.mjs";

const card = readFileSync(new URL("../src/components/controlled-automation-card.tsx", import.meta.url), "utf8");
const service = readFileSync(new URL("../../api/src/automation/automation.service.ts", import.meta.url), "utf8");

const stub = () => null;
const { receiptStatus, quotaLabel, QuotaMeter } = loadWebModule("../src/components/controlled-automation-card.tsx", {
  imports: {
    react: { useCallback: (fn) => fn, useEffect: stub, useState: (v) => [v, stub] },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: "fragment" },
    "@storyboard/ui": { Badge: stub, SurfaceCard: stub },
    "lucide-react": { Pause: stub, Play: stub, RotateCw: stub, ShieldCheck: stub },
    "@/components/provenance-badge": { ProvenanceBadge: stub },
    "@/lib/api": { apiFetch: async () => { throw new Error("offline"); } }
  }
});

test("receipts render the shared ProvenanceBadge with the server-computed provenance", () => {
  assert.match(card, /import \{ ProvenanceBadge \} from "@\/components\/provenance-badge"/);
  assert.match(card, /<ProvenanceBadge\s+provenance=\{row\.provenance(?: \?\? null)?\}/);
  assert.match(card, /formatAutomationRiskReason\(reason\)/, "risk reasons go through the plain-English formatter");
  assert.doesNotMatch(card, /reason\.replaceAll\("_"/, "raw snake_case risk codes never render");
});

test("a failed load offers a one-tap Retry that re-fetches /automation", () => {
  assert.match(card, /data-testid="automation-load-error"/);
  assert.match(card, /onClick=\{retryLoad\}[^>]*>[\s\S]{0,120}Retry/);
  assert.match(card, /setLoadAttempt\(\(n\) => n \+ 1\)/);
  assert.match(card, /\[artistId, initial, sync, loadAttempt\]/, "the load effect re-runs on Retry");
  assert.match(card, /data-testid="automation-save-error"[\s\S]{0,300}Dismiss/, "save failures show an alert with Dismiss");
  assert.match(card, /Never fake success/);
});

test("the top banner distinguishes paused, auto active, and human approval only", () => {
  const policy = readFileSync(new URL("../../../packages/shared/src/automation-policy.ts", import.meta.url), "utf8");
  assert.match(policy, /"Channel automation paused"/);
  assert.match(policy, /`Auto active on \$\{state\.autoChannels\} of \$\{total\} channels`/);
  assert.match(card, /automationTopBannerCopy\(state\)\.title/);
  assert.match(card, /automationTopBannerCopy\(state\)\.detail/);
  assert.match(card, /Pause channels/);
  assert.match(card, /Resume channels/);
  assert.match(card, /Quiet hours active now/);
});

test("each channel shows a daily quota meter with remaining runs", () => {
  assert.equal(quotaLabel({ used: 2, cap: 10, remaining: 8 }), "Today: 2 of 10 auto runs · 8 left");
  assert.equal(quotaLabel({ used: 10, cap: 10, remaining: 0 }), "Today: 10 of 10 auto runs · Daily cap reached", "a capped meter still shows usage and cap");
  assert.equal(receiptStatus({ action: "automation.held", reason: "within_rules" }).label, "Held for a person", "a hold never shows the green success reason");
  assert.equal(receiptStatus({ action: "automation.held", reason: "within_rules" }).variant, "warning");
  const tree = QuotaMeter({ state: { channel: "social_posts", used: 5, cap: 5, remaining: 0 } });
  const bar = elements(tree).find(({ props }) => props?.role === "progressbar");
  assert.ok(bar, "quota renders an accessible progressbar");
  assert.equal(bar.props["aria-valuenow"], 5);
  assert.equal(bar.props["aria-valuemax"], 5);
  assert.match(JSON.stringify(tree), /amber/, "a capped meter turns amber");
  assert.match(card, /<QuotaMeter state=\{channelState\} \/>/);
});

test("receipt status says simulated, sent, or why it held in plain English", () => {
  assert.equal(receiptStatus({ action: "automation.social_reply.auto_sent", delivery: "simulated" }).label, "Simulated delivery");
  assert.equal(receiptStatus({ action: "automation.booking_reply.auto_sent", delivery: "sent" }).label, "Sent");
  assert.equal(receiptStatus({ action: "automation.held", reason: "quiet_hours" }).label, "Quiet hours. Held for a person.");
  assert.equal(receiptStatus({ action: "automation.held" }).label, "Held for a person");
  assert.equal(receiptStatus({ action: "automation.paused" }), null);
});

test("new Controlled Automation copy has no em or en dashes", () => {
  assert.doesNotMatch(card, /[–—]/);
});

test("limit edits are tracked per field so untouched limits refresh from the server", () => {
  assert.match(card, /limitEdits\.current\.caps\.add\(channel\)/);
  assert.match(card, /edits\.caps\.has\("social_posts"\) && prev/);
  assert.match(card, /if \(!edits\.confidence\) setConfidence/);
  assert.match(card, /edits\.quietStart && prev \? prev\.start : next\.settings\.quietHoursStart/);
  assert.match(card, /edits\.quietEnd && prev \? prev\.end : next\.settings\.quietHoursEnd/);
  assert.match(card, /json: limitsPatch\(limitEdits\.current/, "saving limits sends only edited fields");
  assert.match(card, /visibilitychange/, "right now state refreshes when the owner returns");
});

test("social receipt links open the requested Social tab", () => {
  const page = readFileSync(new URL("../src/app/(app)/social/page.tsx", import.meta.url), "utf8");
  const hub = readFileSync(new URL("../src/app/(app)/social/social-hub.tsx", import.meta.url), "utf8");
  assert.match(page, /tab=\{one\(query\.tab\)\}/);
  assert.match(hub, /TABS\.find\(\(\[id\]\) => id === requestedTab\)/, "only known tabs are honored");
});

test("automation audit summaries never print raw camelCase setting keys", () => {
  assert.doesNotMatch(service, /Object\.keys\(changes\)\.join/);
  assert.match(service, /formatAutomationChangesSummary\(changes\)/);
  assert.match(service, /provenance: automationReceiptProvenance\(/);
  assert.match(service, /lockAutomationArtist\(tx, artistId\)/, "settings writes keep the band lock");
});

test("an Auto post claim is an approval even if execution later fails", () => {
  const action = "automation.social_post.auto_published";
  assert.match(card, /case "automation.social_post.auto_published": return "Rule approval"/);
  for (const reason of [undefined, null, "within_rules"]) {
    const status = receiptStatus({ action, reason });
    assert.equal(status.label, "Check Social for results");
    assert.equal(status.variant, "warning");
  }
  assert.equal(receiptStatus({ action, delivery: "simulated" }).label, "Simulation only");
  assert.equal(receiptStatus({ action, delivery: "sent" }).label, "Sent");
});

test("Settings describes the separate booking switch and persistent effects even while paused", () => {
  assert.match(card, /booking agent can create, confirm or release holds/i);
  assert.match(card, /separate kill switch/i);
  assert.match(card, /owner who set Auto loses access/);
  assert.doesNotMatch(card, /Pause all automation|All automation paused/);
});
