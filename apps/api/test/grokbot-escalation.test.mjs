import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const m = await import(pathToFileURL(join(dir, "..", "dist", path)).href); return m.default ?? m; };
const sig = await load("grokbot/grokbot-signature.js");
const payloadMod = await load("grokbot/grokbot-payload.js");
const callbackMod = await load("grokbot/grokbot-callback.controller.js");
const csrfSrc = (await import("node:fs")).readFileSync(join(dir, "..", "src", "auth", "csrf-origin.guard.ts"), "utf8");

const SECRET = "s".repeat(40);

test("signature round-trips and rejects tampering, wrong secret and stale timestamps", () => {
  const body = JSON.stringify({ escalationId: "e1", status: "answered", note: "ok" });
  const ts = 1_800_000_000;
  const header = sig.signGrokBotBody(SECRET, ts, body);
  assert.match(header, /^v1=[0-9a-f]{64}$/);
  assert.deepEqual(sig.verifyGrokBotSignature({ secret: SECRET, rawBody: body, signatureHeader: header, timestampHeader: String(ts), nowSeconds: ts + 10 }), { ok: true });
  assert.equal(sig.verifyGrokBotSignature({ secret: SECRET, rawBody: body + " ", signatureHeader: header, timestampHeader: String(ts), nowSeconds: ts }).reason, "mismatch");
  assert.equal(sig.verifyGrokBotSignature({ secret: "x".repeat(40), rawBody: body, signatureHeader: header, timestampHeader: String(ts), nowSeconds: ts }).reason, "mismatch");
  assert.equal(sig.verifyGrokBotSignature({ secret: SECRET, rawBody: body, signatureHeader: header, timestampHeader: String(ts), nowSeconds: ts + 301 }).reason, "timestamp_expired");
  assert.equal(sig.verifyGrokBotSignature({ secret: SECRET, rawBody: body, signatureHeader: undefined, timestampHeader: String(ts) }).reason, "missing");
  assert.equal(sig.verifyGrokBotSignature({ secret: SECRET, rawBody: null, signatureHeader: header, timestampHeader: String(ts) }).reason, "missing");
});

const base = {
  escalationId: "esc1", createdAt: new Date("2026-12-03T06:00:00Z"), artist: { id: "a1", slug: "band", name: "Band" },
  venue: { id: "v1", name: "Venue", city: "Austin" }, venuePublicPhone: "+1 512 555 0100", opportunityId: "o1", replyId: null,
  summary: "Ask about a Friday", deepLink: "https://web.example/booking?opportunity=o1", requestedBy: { id: "op1", name: "Owner" },
  suggestedByApp: false, callbackUrl: "https://api.example/integrations/grokbot/callback"
};


test("outbound webhook also carries a GitHub-style X-Hub-Signature-256 over the raw body", () => {
  const body = JSON.stringify({ type: "research", venue: { name: "TEST - ignore" } });
  const header = sig.signGrokBotHubBody(SECRET, body);
  assert.match(header, /^sha256=[0-9a-f]{64}$/);
  assert.equal(header, sig.signGrokBotHubBody(SECRET, body));
  assert.notEqual(header, sig.signGrokBotHubBody(SECRET, body + " "));
  assert.notEqual(header, sig.signGrokBotBody(SECRET, 1, body), "hub signature must not include the timestamp prefix");
  const src = readFileSync(join(dir, "..", "src", "grokbot", "grokbot-escalations.service.ts"), "utf8");
  const signatureSrc = readFileSync(join(dir, "..", "src", "grokbot", "grokbot-signature.ts"), "utf8");
  assert.match(src, /grokBotDispatchHeaders\(/);
  assert.match(src, /bearerToken: this\.config\.get<string>\("GROKBOT_WEBHOOK_BEARER_TOKEN"\)/);
  assert.doesNotMatch(src, /this\.log\.\w+\([\s\S]{0,120}(?:Authorization|BEARER_TOKEN|Bearer )/i);
  assert.match(signatureSrc, /\[GROKBOT_HUB_SIGNATURE_HEADER\]: signGrokBotHubBody\(input\.secret, input\.body\)/);
  assert.match(signatureSrc, /"x-storyboard-signature": signGrokBotBody\(input\.secret, input\.timestamp, input\.body\)/);
  assert.match(signatureSrc, /"x-storyboard-event": GROKBOT_ESCALATION_EVENT/);
  assert.match(signatureSrc, /headers\.Authorization = `Bearer \$\{token\}`/);
  const payload = readFileSync(join(dir, "..", "src", "grokbot", "grokbot-payload.ts"), "utf8");
  const docs = readFileSync(join(dir, "..", "..", "..", "docs", "grok-bot-handoff.md"), "utf8");
  assert.match(payload, /GROKBOT_ESCALATION_EVENT = "storyboard\.grokbot\.escalation"/);
  assert.match(docs, /x-storyboard-event: storyboard\.grokbot\.escalation/);
  assert.doesNotMatch(src, /"x-storyboard-event": "grokbot\.escalation"/);
});

test("payload carries the documented fields and only a call includes the public phone", () => {
  const call = payloadMod.buildGrokBotPayload({ ...base, kind: "call" });
  assert.deepEqual(Object.keys(call).sort(), ["band", "bookingId", "callback", "createdAt", "deepLink", "escalationId", "event", "replyId", "requestedBy", "suggestedByApp", "summary", "type", "venue", "version", "workspace", "brief"].sort());
  assert.equal(call.brief, null, "no brief unless the approved handoff has one");
  const brief = { plan: { ask: "Ask about Friday", dates: ["Fri Dec 11"], fee: "No floor set.", fallback: "Ask for next dates." }, guardrails: ["Speak as the band's booking manager."], text: "Goal" };
  assert.deepEqual(payloadMod.buildGrokBotPayload({ ...base, kind: "call", brief }).brief, brief);
  assert.equal(call.venue.publicPhone, "+1 512 555 0100");
  assert.equal(call.bookingId, "o1");
  for (const kind of ["negotiate", "research", "reply_chase", "other"]) {
    const p = payloadMod.buildGrokBotPayload({ ...base, kind });
    assert.equal("publicPhone" in p.venue, false, `${kind} must not carry a phone`);
  }
  const json = JSON.stringify(call);
  assert.doesNotMatch(json, /@/, "no email addresses in the payload");
  assert.equal(payloadMod.buildGrokBotPayload({ ...base, kind: "other", requestedBy: { id: "op1", name: null } }).requestedBy.name, "Band owner");
});

test("deep links point back at the reply, booking or venue", () => {
  assert.equal(payloadMod.grokBotDeepLink("https://w.example/", { replyId: "r1", opportunityId: "o1", venueId: "v1" }), "https://w.example/booking-inbox#reply-r1");
  assert.equal(payloadMod.grokBotDeepLink("https://w.example", { replyId: null, opportunityId: "o1", venueId: "v1" }), "https://w.example/booking?opportunity=o1");
  assert.equal(payloadMod.grokBotDeepLink("https://w.example", { replyId: null, opportunityId: null, venueId: "v1" }), "https://w.example/venues?venue=v1");
});

test("callback answers are strict: no recipients, no send instructions", () => {
  const schema = callbackMod.grokBotAnswerSchema;
  assert.equal(schema.safeParse({ escalationId: "e", status: "answered", note: "n" }).success, true);
  assert.equal(schema.safeParse({ escalationId: "e", status: "answered", draftReply: { subject: "s", body: "b" } }).success, true);
  assert.equal(schema.safeParse({ escalationId: "e", status: "answered", note: "n", send: true }).success, false);
  assert.equal(schema.safeParse({ escalationId: "e", status: "answered", draftReply: { subject: "s", body: "b", to: "x@y.z" } }).success, false);
  assert.equal(schema.safeParse({ escalationId: "e", status: "sent" }).success, false);
});

test("callback controller fails closed without a secret or with a bad signature", async () => {
  const svcCalls = [];
  const svc = { receiveAnswer: async (a) => { svcCalls.push(a); return { ok: true }; } };
  const body = JSON.stringify({ escalationId: "e", status: "answered", note: "n" });
  const unconfigured = new callbackMod.GrokBotCallbackController({ get: () => undefined }, svc);
  await assert.rejects(() => unconfigured.callback({ rawBody: body }, "v1=00", "1"), (e) => e.getStatus() === 503);
  const ctrl = new callbackMod.GrokBotCallbackController({ get: () => SECRET }, svc);
  const ts = Math.floor(Date.now() / 1000);
  await assert.rejects(() => ctrl.callback({ rawBody: body }, "v1=" + "0".repeat(64), String(ts)), (e) => e.getStatus() === 401);
  assert.equal(svcCalls.length, 0);
  const ok = await ctrl.callback({ rawBody: body }, sig.signGrokBotBody(SECRET, ts, body), String(ts));
  assert.deepEqual(ok, { ok: true });
  assert.equal(svcCalls.length, 1);
  const empty = JSON.stringify({ escalationId: "e", status: "answered" });
  await assert.rejects(() => ctrl.callback({ rawBody: empty }, sig.signGrokBotBody(SECRET, ts, empty), String(ts)), (e) => e.getStatus() === 400);
});

test("only the HMAC callback path skips the browser origin check", () => {
  assert.match(csrfSrc, /path\.startsWith\("\/integrations\/grokbot\/callback"\)/);
  assert.doesNotMatch(csrfSrc, /grokbot\/escalations/);
});
