import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "crypto";

const ALGO = "aes-256-gcm";
const IV_LEN = 12;
const KEY_LEN = 32;

/** Payloads written without a keyring (v: 1) are read with this key id. */
export const LEGACY_SECRET_KID = "legacy";

const KID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;

function decodeKey(raw: string): Buffer {
  const t = raw.trim();
  try {
    const buf = Buffer.from(t, "base64");
    if (buf.length === KEY_LEN) {
      return buf;
    }
  } catch {
    /* fall through */
  }
  return scryptSync(t, "storyboard-integration-secrets", KEY_LEN);
}

function strictKey(raw: string): Buffer | null {
  const t = raw.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) return null;
  const buf = Buffer.from(t.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return buf.length === KEY_LEN ? buf : null;
}

export type SecretKeyringEntry = { kid: string; key: Buffer };

export type ParsedSecretKeyring =
  | { ok: true; entries: SecretKeyringEntry[] }
  | { ok: false; error: string };

/**
 * Parses INTEGRATION_SECRETS_KEYS: comma-separated `kid:base64key` entries.
 * The first entry encrypts new payloads; the rest only decrypt. Each key must
 * be 32 random bytes, base64 or base64url encoded. Errors never echo key text.
 */
export function parseSecretKeyring(raw: string | undefined | null): ParsedSecretKeyring {
  const text = raw?.trim();
  if (!text) return { ok: true, entries: [] };
  const entries: SecretKeyringEntry[] = [];
  const seen = new Set<string>();
  for (const [index, part] of text.split(",").entries()) {
    const item = part.trim();
    if (!item) continue;
    const colon = item.indexOf(":");
    if (colon <= 0) return { ok: false, error: `entry ${index + 1} must look like kid:base64key` };
    const kid = item.slice(0, colon).trim();
    if (!KID_PATTERN.test(kid)) {
      return { ok: false, error: `entry ${index + 1} has a key id that is not 1-32 letters, digits, dot, dash or underscore` };
    }
    if (kid === LEGACY_SECRET_KID) return { ok: false, error: `key id "${LEGACY_SECRET_KID}" is reserved for INTEGRATION_SECRETS_ENCRYPTION_KEY` };
    if (seen.has(kid)) return { ok: false, error: `key id "${kid}" appears more than once` };
    const key = strictKey(item.slice(colon + 1));
    if (!key) return { ok: false, error: `key "${kid}" must be 32 random bytes, base64 encoded (openssl rand -base64 32)` };
    seen.add(kid);
    entries.push({ kid, key });
  }
  return { ok: true, entries };
}

type BlobV1 = { v: 1; iv: string; tag: string; d: string };
type BlobV2 = { v: 2; kid: string; iv: string; tag: string; d: string };

export type SecretBlobInfo = { version: 1 | 2; kid: string | null };

function parseBlob(blob: string): BlobV1 | BlobV2 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(blob, "base64url").toString("utf8"));
  } catch {
    throw new Error("Unreadable secrets blob");
  }
  const row = parsed as { v?: unknown; kid?: unknown; iv?: unknown; tag?: unknown; d?: unknown } | null;
  if (row?.v === 1 && typeof row.iv === "string" && typeof row.tag === "string" && typeof row.d === "string") {
    return row as BlobV1;
  }
  if (row?.v === 2 && typeof row.kid === "string" && typeof row.iv === "string" &&
      typeof row.tag === "string" && typeof row.d === "string") {
    return row as BlobV2;
  }
  throw new Error("Unsupported secrets blob version");
}

function seal(key: Buffer, payload: unknown) {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return { iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), d: enc.toString("base64url") };
}

function open(key: Buffer, row: { iv: string; tag: string; d: string }): unknown {
  const decipher = createDecipheriv(ALGO, key, Buffer.from(row.iv, "base64url"));
  decipher.setAuthTag(Buffer.from(row.tag, "base64url"));
  const plain = Buffer.concat([decipher.update(Buffer.from(row.d, "base64url")), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

/**
 * AES-256-GCM envelope for stored OAuth material.
 *
 * - v: 1 payloads have no key id. They are written only when no keyring is
 *   configured, and read with INTEGRATION_SECRETS_ENCRYPTION_KEY (then each
 *   keyring key), so a rollback to the previous release still reads them.
 * - v: 2 payloads carry `kid` and are written with the first keyring entry.
 *
 * Errors name the problem, never key or payload text.
 */
export class SecretBox {
  private readonly legacyKey: Buffer | null;
  private readonly keyring: SecretKeyringEntry[];

  constructor(legacyKeyMaterial: string | undefined, keyringSpec?: string | undefined) {
    this.legacyKey = legacyKeyMaterial?.trim() ? decodeKey(legacyKeyMaterial) : null;
    const parsed = parseSecretKeyring(keyringSpec);
    if (!parsed.ok) throw new Error(`INTEGRATION_SECRETS_KEYS is invalid: ${parsed.error}`);
    this.keyring = parsed.entries;
  }

  configured(): boolean {
    return Boolean(this.legacyKey) || this.keyring.length > 0;
  }

  /** Key id new payloads are written with: the first keyring entry, else `legacy`. */
  activeKid(): string | null {
    if (this.keyring[0]) return this.keyring[0].kid;
    return this.legacyKey ? LEGACY_SECRET_KID : null;
  }

  kids(): string[] {
    return [...this.keyring.map((row) => row.kid), ...(this.legacyKey ? [LEGACY_SECRET_KID] : [])];
  }

  encryptJson(payload: unknown): string {
    const active = this.activeKid();
    if (!active) throw new Error("INTEGRATION_SECRETS_ENCRYPTION_KEY is not configured");
    return this.encryptJsonWith(payload, active);
  }

  /**
   * Writes under a named key. `legacy` writes a v: 1 payload the previous
   * release can read; any other id writes v: 2 with that `kid`.
   */
  encryptJsonWith(payload: unknown, kid: string): string {
    if (kid === LEGACY_SECRET_KID) {
      if (!this.legacyKey) throw new Error("INTEGRATION_SECRETS_ENCRYPTION_KEY is not configured");
      const body: BlobV1 = { v: 1, ...seal(this.legacyKey, payload) };
      return Buffer.from(JSON.stringify(body)).toString("base64url");
    }
    const entry = this.keyring.find((row) => row.kid === kid);
    if (!entry) throw new Error(`No integration secrets key with id "${kid}" is configured`);
    const body: BlobV2 = { v: 2, kid: entry.kid, ...seal(entry.key, payload) };
    return Buffer.from(JSON.stringify(body)).toString("base64url");
  }

  decryptJson<T>(blob: string): T {
    if (!this.configured()) {
      throw new Error("INTEGRATION_SECRETS_ENCRYPTION_KEY is not configured");
    }
    const row = parseBlob(blob);
    if (row.v === 2) {
      const entry = this.keyring.find((item) => item.kid === row.kid);
      if (!entry) throw new Error(`No integration secrets key with id "${KID_PATTERN.test(row.kid) ? row.kid : "?"}" is configured`);
      try {
        return open(entry.key, row) as T;
      } catch {
        throw new Error("Secrets blob did not decrypt with its key");
      }
    }
    const candidates = [...(this.legacyKey ? [this.legacyKey] : []), ...this.keyring.map((item) => item.key)];
    for (const key of candidates) {
      try {
        return open(key, row) as T;
      } catch {
        /* try the next key */
      }
    }
    throw new Error("Secrets blob did not decrypt with any configured key");
  }

  /** Version and key id of a payload, without decrypting it. */
  static describe(blob: string): SecretBlobInfo {
    const row = parseBlob(blob);
    return row.v === 2 ? { version: 2, kid: row.kid } : { version: 1, kid: null };
  }

  /** True when the payload is not already written under `kid` in that key's format. */
  static needsRewrite(blob: string, kid: string): boolean {
    const info = SecretBox.describe(blob);
    if (kid === LEGACY_SECRET_KID) return info.version !== 1;
    return info.version !== 2 || info.kid !== kid;
  }
}
