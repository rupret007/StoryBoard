import { createHmac } from "node:crypto";
import { hashOpaqueToken } from "../auth/opaque-token";

/**
 * Stable, rotatable, opaque unsubscribe token. The server can recompute it for
 * each send; only its SHA-256 hash is stored, so a database read cannot be
 * turned into a working unsubscribe link.
 */
export function deriveUnsubscribeToken(secret: string, preferenceId: string, version: number): string {
  return createHmac("sha256", secret).update(`notification-unsubscribe:${preferenceId}:${version}`).digest("base64url");
}

export function hashUnsubscribeToken(token: string): string {
  return hashOpaqueToken(token);
}
