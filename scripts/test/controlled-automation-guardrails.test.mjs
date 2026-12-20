import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import shared from "../../packages/shared/dist/index.js";

const root = join(import.meta.dirname, "../..");
test("public source contains no private names", () => {
  for (const dir of ["app/(public)", "components/landing"]) {
    const files = readdirSync(join(root, "apps/web/src", dir), { recursive: true, withFileTypes: true });
    assert.ok(files.some(file => file.isFile()));
    for (const file of files.filter(file => file.isFile())) {
      const path = join(file.parentPath, file.name);
      assert.doesNotMatch(readFileSync(path, "utf8"), /storyboard|stalemate|rad\s*dad|grok\s*bot|andrea|\bbob\b/i, path);
    }
  }
});

test("new bands start with every channel on Approve first", () => {
  const schema = readFileSync(join(root, "prisma/schema.prisma"), "utf8");
  const model = schema.match(/model BandAutomationSettings\s*\{([^}]+)\}/)[1].replace(/\/\/.*$/gm, "");
  const levels = model.split("\n").filter(line => /\bAutomationLevel\b/.test(line));
  assert.equal(levels.length, shared.automationChannels.length);
  for (const line of levels) assert.match(line, /AutomationLevel\s+@default\(APPROVE_FIRST\)/);
  assert.match(model, /pausedAll\s+Boolean\s+@default\(false\)/);
  assert.ok(Number(model.match(/minConfidenceScore\s+Int\s+@default\((\d+)\)/)?.[1]) >= 70);
});

test("every auto channel honors hard holds and the configured threshold", () => {
  const settings = { ...shared.defaultBandAutomationSettings, minConfidenceScore: 91,
    bookingEmailRepliesLevel: "AUTO_WITHIN_RULES", socialPostsLevel: "AUTO_WITHIN_RULES", socialRepliesLevel: "AUTO_WITHIN_RULES" };
  for (const channel of shared.automationChannels) {
    const decide = extra => shared.evaluateAutomationDecision({ settings, channel, todayAutoCount: 0,
      now: new Date("2030-06-05T18:00:00Z"), confidenceScore: 91, riskLevel: "low", ...extra });
    assert.equal(decide({}).decision, "auto_execute");
    for (const extra of [
      ...["isOptedOut", "isFinancialOrContractual", "isDisputeOrNegativeSentiment", "isSpam"].map(key => ({ flags: { [key]: true } })),
      { settings: { ...settings, pausedAll: true } }, { todayAutoCount: shared.automationChannelCap(settings, channel) },
      { todayAutoCount: 101 }, { confidenceScore: 90 }, { confidenceScore: undefined }, { riskLevel: "high" }
    ]) assert.equal(decide(extra).decision, "require_approval", channel);
  }
});
