import { createHmac, timingSafeEqual } from "node:crypto";
import { GROKBOT_ESCALATION_EVENT } from "./grokbot-payload";

export const GROKBOT_CALLBACK_PATH = "/integrations/grokbot/callback";
export const GROKBOT_MAX_RAW_BODY_BYTES = 64 * 1024;
export const GROKBOT_SIGNATURE_TOLERANCE_SECONDS = 300;
export const GROKBOT_SIGNATURE_HEADER = "x-storyboard-signature";
export const GROKBOT_TIMESTAMP_HEADER = "x-storyboard-timestamp";
/** GitHub-style header accepted by the Grok Bot webhook receiver on the outbound POST. */
export const GROKBOT_HUB_SIGNATURE_HEADER = "X-Hub-Signature-256";

/** v1=hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`)) — used on the inbound callback. */
export function signGrokBotBody(secret: string, timestamp: number, rawBody: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex")}`;
}

/** `sha256=<hex HMAC-SHA256(secret, rawBody)>` — used on the outbound webhook only. */
export function signGrokBotHubBody(secret: string, rawBody: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

/** Optional outbound bearer. Shorter values are ignored so a blank or partial env cannot authenticate. */
export const GROKBOT_BEARER_MIN_LENGTH = 16;

/**
 * Headers for the owner-approved webhook POST. The bearer token is added only when
 * `GROKBOT_WEBHOOK_BEARER_TOKEN` is set. Callers must not log this object.
 */
export function grokBotDispatchHeaders(input: {
  secret: string;
  timestamp: number;
  body: string;
  bearerToken?: string | null | undefined;
}): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-storyboard-event": GROKBOT_ESCALATION_EVENT,
    "x-storyboard-timestamp": String(input.timestamp),
    "x-storyboard-signature": signGrokBotBody(input.secret, input.timestamp, input.body),
    [GROKBOT_HUB_SIGNATURE_HEADER]: signGrokBotHubBody(input.secret, input.body)
  };
  const token = typeof input.bearerToken === "string" ? input.bearerToken.trim() : "";
  if (token.length >= GROKBOT_BEARER_MIN_LENGTH) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export type GrokBotVerifyResult = { ok: true } | { ok: false; reason: "missing" | "timestamp_expired" | "mismatch" };

export function verifyGrokBotSignature(input: {
  secret: string;
  rawBody: string | null;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  nowSeconds?: number;
}): GrokBotVerifyResult {
  const { secret, rawBody, signatureHeader, timestampHeader } = input;
  if (!rawBody || !signatureHeader || !timestampHeader || !/^\d{1,12}$/.test(timestampHeader)) return { ok: false, reason: "missing" };
  const ts = Number(timestampHeader);
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > GROKBOT_SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: "timestamp_expired" };
  const expected = Buffer.from(signGrokBotBody(secret, ts, rawBody), "utf8");
  const given = Buffer.from(signatureHeader.trim(), "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: "mismatch" };
  return { ok: true };
}
