import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const live = loadWebModule("../src/app/(app)/grok-bot/grok-bot-live.ts");

test("live polling is limited to handoffs Grok Bot is still working on", () => {
  assert.equal(live.GROKBOT_LIVE_POLL_MS, 6_000);
  assert.equal(live.grokBotNeedsLivePoll([{ status: "awaiting_approval" }, { status: "failed" }, { status: "answered" }]), false);
  assert.equal(live.grokBotNeedsLivePoll([{ status: "sent" }]), true);
  assert.equal(live.grokBotNeedsLivePoll([{ status: "in_progress" }]), true);
  assert.equal(live.grokBotNeedsLivePoll([]), false);
});

test("dispatch alerts are the known safe messages only", () => {
  assert.equal(live.handoffDispatchAlert("webhook responded 502"), "Grok Bot did not accept the handoff (502).");
  assert.equal(live.handoffDispatchAlert("webhook timed out"), "Grok Bot did not answer in time.");
  assert.equal(live.handoffDispatchAlert("webhook unreachable"), "Grok Bot could not be reached.");
  assert.equal(live.handoffDispatchAlert("dispatch pending"), null);
  assert.equal(live.handoffDispatchAlert("Bearer secret booker@venue.example +1 512 555 0100"), null);
  assert.equal(live.handoffDispatchAlert(null), null);
});

test("copy text is the packet or the briefing, never an invented note", () => {
  assert.equal(live.briefingCopyText(null), "");
  assert.equal(live.briefingCopyText({ text: "Goal: research" }), "Goal: research");
  assert.equal(live.briefingCopyText({ text: "hidden", packet: { version: 2, mode: "review_only" } }), "{\n  \"version\": 2,\n  \"mode\": \"review_only\"\n}");
});

test("clipboard briefing text drops hidden characters, phones, emails, and tokens", () => {
  const dirty = "Reach booker@venue.example or +1 512 555 0100\u200b. Token sk-abcdefghijklmnop";
  const scrubbed = live.scrubbedBriefingCopy({ text: dirty });
  assert.equal(scrubbed.includes("booker@"), false);
  assert.equal(scrubbed.includes("512"), false);
  assert.equal(scrubbed.includes("sk-"), false);
  assert.match(scrubbed, /\[redacted\]/);
  assert.equal(live.scrubbedBriefingCopy(null), "");
});

test("live polling backs off and stops on auth failures or repeated errors", () => {
  assert.equal(live.grokBotPollDelay(0), 6_000);
  assert.equal(live.grokBotPollDelay(1), 12_000);
  assert.equal(live.grokBotPollDelay(2), 24_000);
  assert.equal(live.grokBotPollDelay(3), null);
  assert.equal(live.grokBotPollDelay(0, 401), null);
  assert.equal(live.grokBotPollDelay(0, 403), null);
  assert.equal(live.grokBotPollDelay(1, 500), 12_000);
});
