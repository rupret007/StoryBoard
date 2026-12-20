import { createHmac } from "node:crypto";

export const BAND_HASH_TAG = "band";
export const BAND_HASH_LENGTH = 16;

/**
 * Deterministic one-way band tag for error reports. The raw artist id, band
 * name, email, and other PII never leave this helper.
 */
export function hashBandId(
  artistId: string | null | undefined,
  secret: string | null | undefined = process.env.SESSION_SECRET
): string | undefined {
  const id = artistId?.trim();
  const key = secret?.trim();
  if (!id || !key) return undefined;
  return createHmac("sha256", key).update(`band:${id}`).digest("hex").slice(0, BAND_HASH_LENGTH);
}

export function bandIdFromUnknown(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
