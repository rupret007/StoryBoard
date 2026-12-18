import { createHmac, timingSafeEqual } from "node:crypto";

export const SOCIAL_MEDIA_TOKEN_MIN_SECONDS = 60 * 60;
export const SOCIAL_MEDIA_TOKEN_MAX_SECONDS = 24 * 60 * 60;
export const SOCIAL_MEDIA_TOKEN_DEFAULT_SECONDS = SOCIAL_MEDIA_TOKEN_MIN_SECONDS;

export function clampSocialMediaTokenTtl(seconds: number): number {
  if (!Number.isFinite(seconds)) return SOCIAL_MEDIA_TOKEN_DEFAULT_SECONDS;
  const whole = Math.floor(seconds);
  return Math.min(SOCIAL_MEDIA_TOKEN_MAX_SECONDS, Math.max(SOCIAL_MEDIA_TOKEN_MIN_SECONDS, whole));
}

export function issueSocialMediaPublicToken(
  secret: string,
  assetId: string,
  nowMs: number,
  ttlSeconds = SOCIAL_MEDIA_TOKEN_DEFAULT_SECONDS
): string {
  const expiresAt = Math.floor(nowMs / 1000) + clampSocialMediaTokenTtl(ttlSeconds);
  return `${expiresAt}.${macFor(secret, assetId, expiresAt)}`;
}

/** Expired, permanent, or over-long tokens are rejected. Callers answer 404. */
export function verifySocialMediaPublicToken(secret: string, assetId: string, token: string, nowMs: number): boolean {
  const parsed = parseToken(token);
  if (!parsed) return false;
  const now = Math.floor(nowMs / 1000);
  if (parsed.expiresAt <= now) return false;
  if (parsed.expiresAt - now > SOCIAL_MEDIA_TOKEN_MAX_SECONDS) return false;
  const expected = Buffer.from(macFor(secret, assetId, parsed.expiresAt));
  const actual = Buffer.from(parsed.mac);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function parseToken(token: string): { expiresAt: number; mac: string } | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const expRaw = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  if (!/^\d{10}$/.test(expRaw) || !/^[a-f0-9]{32}$/.test(mac)) return null;
  return { expiresAt: Number(expRaw), mac };
}

function macFor(secret: string, assetId: string, expiresAt: number): string {
  return createHmac("sha256", secret).update(`social-media:${assetId}:${expiresAt}`).digest("hex").slice(0, 32);
}
