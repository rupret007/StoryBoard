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

test("the oldest fresh dispatch pending row schedules the unlock, and a stale or timeless row does not", () => {
  const now = Date.parse("2026-12-13T12:00:00.000Z");
  const fresh = { status: "failed", lastError: "dispatch pending", updatedAt: "2026-12-13T11:59:30.000Z" };
  const olderFresh = { status: "failed", lastError: "dispatch pending", updatedAt: "2026-12-13T11:59:00.000Z" };
  const stale = { status: "failed", lastError: "dispatch pending", updatedAt: "2026-12-13T11:57:00.000Z" };
  const timeless = { status: "failed", lastError: "dispatch pending" };
  assert.equal(live.freshDispatchPendingUnlockAt([fresh], now), Date.parse("2026-12-13T11:59:30.000Z") + 120_000 + 1);
  assert.equal(live.freshDispatchPendingUnlockAt([fresh, olderFresh, stale, timeless], now), Date.parse("2026-12-13T11:59:00.000Z") + 120_000 + 1);
  assert.equal(live.freshDispatchPendingUnlockAt([stale, timeless, { status: "sent", lastError: "dispatch pending", updatedAt: fresh.updatedAt }], now), null);
  assert.equal(live.freshDispatchPendingUnlockAt([{ status: "failed", lastError: "webhook timed out", updatedAt: fresh.updatedAt }], now), null);
});

test("a fresh dispatch pending stays in flight and a stale one can be retried", () => {
  const now = Date.parse("2026-12-13T12:00:00.000Z");
  assert.equal(live.DISPATCH_PENDING_STALE_MS, 120_000);
  assert.equal(live.handoffDispatchInFlight({ lastError: "webhook responded 502", updatedAt: "2026-12-13T11:00:00.000Z" }, now), false);
  assert.equal(live.handoffDispatchInFlight({ lastError: "dispatch pending" }, now), true);
  assert.equal(live.handoffDispatchInFlight({ lastError: "dispatch pending", updatedAt: "2026-12-13T11:59:30.000Z" }, now), true);
  assert.equal(live.handoffDispatchInFlight({ lastError: "dispatch pending", updatedAt: "2026-12-13T11:58:00.000Z" }, now), true);
  assert.equal(live.handoffDispatchInFlight({ lastError: "dispatch pending", updatedAt: "2026-12-13T11:57:00.000Z" }, now), false);
  assert.equal(live.handoffDispatchInFlight({ lastError: "dispatch pending", updatedAt: "not-a-date" }, now), true);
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
