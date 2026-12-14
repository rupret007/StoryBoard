import { Injectable, type OnModuleDestroy, type OnModuleInit, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import { closeRedisQuietly } from "../common/shutdown";

const KEY_PREFIX = "storyboard:oauth-pkce:";
const VERIFIER_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;

type PkceRedis = {
  set(key: string, value: string, expiryMode: "EX", ttlSeconds: number, existence: "NX"): Promise<string | null>;
  getdel(key: string): Promise<string | null>;
};

/**
 * Holds a Google PKCE verifier in Redis, keyed by a nonce that is the only
 * PKCE field in the signed OAuth state. `take` deletes the entry, so the
 * same state cannot be exchanged twice. The verifier is never logged.
 */
@Injectable()
export class OAuthPkceStore implements OnModuleInit, OnModuleDestroy {
  private redis?: PkceRedis;
  private owned?: Redis;

  constructor(private readonly config: ConfigService) {}

  /** Unit tests pass a stand-in so they never open a real Redis connection. */
  useClient(client: PkceRedis) {
    this.redis = client;
    return this;
  }

  onModuleInit() {
    if (this.redis) return;
    const url = this.config.get<string>("REDIS_URL");
    if (!url) return;
    this.owned = new Redis(url, { maxRetriesPerRequest: 1 });
    this.redis = this.owned;
  }

  async onModuleDestroy() {
    await closeRedisQuietly(this.owned);
  }

  async put(nonce: string, verifier: string, ttlSeconds: number): Promise<void> {
    if (!VERIFIER_PATTERN.test(verifier) || !VERIFIER_PATTERN.test(nonce)) {
      throw new ServiceUnavailableException("Google connect could not start a sign-in check");
    }
    if (!this.redis) {
      throw new ServiceUnavailableException("Google connect could not start a sign-in check");
    }
    const saved = await this.redis.set(KEY_PREFIX + nonce, verifier, "EX", ttlSeconds, "NX");
    if (saved !== "OK") {
      throw new ServiceUnavailableException("Google connect could not start a sign-in check");
    }
  }

  /** Returns the verifier once. A second call, or a missing entry, returns null. */
  async take(nonce: string): Promise<string | null> {
    if (!this.redis || !VERIFIER_PATTERN.test(nonce)) return null;
    try {
      const value = await this.redis.getdel(KEY_PREFIX + nonce);
      return typeof value === "string" && VERIFIER_PATTERN.test(value) ? value : null;
    } catch {
      return null;
    }
  }
}

/** In-memory stand-in for unit tests. One `take` consumes the verifier. */
export function memoryPkceRedis(): PkceRedis {
  const rows = new Map<string, { value: string; expiresAt: number }>();
  return {
    async set(key, value, _expiryMode, ttlSeconds, existence) {
      if (existence === "NX" && rows.has(key)) return null;
      rows.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
      return "OK";
    },
    async getdel(key) {
      const row = rows.get(key);
      rows.delete(key);
      if (!row || row.expiresAt <= Date.now()) return null;
      return row.value;
    }
  };
}
