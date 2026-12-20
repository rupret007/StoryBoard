import Redis from "ioredis";

type FixedWindowRateLimitOptions = {
  limit: number;
  windowMs: number;
  maxKeys: number;
  now?: () => number;
};

/**
 * In-memory fixed-window limiter, per API process.
 * Fails closed: an unknown key, a full table that cannot be pruned, or any internal error denies the request.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private readonly now: () => number;

  constructor(private readonly options: FixedWindowRateLimitOptions) {
    this.now = options.now ?? Date.now;
  }

  allow(key: string | undefined): boolean {
    try {
      if (!key) return false;
      const now = this.now();
      const current = this.windows.get(key);
      if (current && current.resetAt > now) {
        if (current.count >= this.options.limit) return false;
        current.count += 1;
        return true;
      }
      if (!current && this.windows.size >= this.options.maxKeys) {
        this.prune(now);
        if (this.windows.size >= this.options.maxKeys) return false;
      }
      this.windows.set(key, { count: 1, resetAt: now + this.options.windowMs });
      return true;
    } catch {
      return false;
    }
  }

  retryAfterSeconds(key: string | undefined): number {
    const window = key ? this.windows.get(key) : undefined;
    const remaining = window ? window.resetAt - this.now() : this.options.windowMs;
    return Math.max(1, Math.ceil(remaining / 1000));
  }

  private prune(now: number) {
    for (const [key, window] of this.windows) if (window.resetAt <= now) this.windows.delete(key);
  }
}

// Set expiry only on the first hit. Denied attempts cannot slide the window.
const incrementWindow = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
  return count
`;

export class RedisFixedWindowRateLimiter {
  private readonly redis: Redis | undefined;
  private readonly memory: FixedWindowRateLimiter;

  constructor(
    private readonly namespace: string,
    private readonly options: FixedWindowRateLimitOptions,
    url = process.env.NODE_TEST_CONTEXT || options.now ? undefined : process.env.REDIS_URL
  ) {
    this.memory = new FixedWindowRateLimiter(options);
    if (url) {
      this.redis = new Redis(url, {
        lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 1000, commandTimeout: 2000,
        autoResendUnfulfilledCommands: false
      });
    }
  }

  private bucket(key: string) {
    return `storyboard:rate:${this.namespace}:${key}`;
  }

  async allow(key: string | undefined): Promise<boolean> {
    if (!key) return false;
    if (!this.redis) return this.memory.allow(key);
    try {
      const count = await this.redis.eval(incrementWindow, 1, this.bucket(key), this.options.windowMs);
      return typeof count === "number" && count > 0 && count <= this.options.limit;
    } catch {
      // Never grant a fresh per-process allowance during a deployed Redis outage.
      return process.env.NODE_ENV === "test" && this.memory.allow(key);
    }
  }

  async retryAfterSeconds(key: string | undefined): Promise<number> {
    if (!this.redis) return this.memory.retryAfterSeconds(key);
    if (key) {
      try {
        const ttl = await this.redis.pttl(this.bucket(key));
        if (ttl >= 0) return Math.max(1, Math.ceil(ttl / 1000));
      } catch {
        if (process.env.NODE_ENV === "test") return this.memory.retryAfterSeconds(key);
      }
    }
    return Math.ceil(this.options.windowMs / 1000);
  }

  onModuleDestroy() {
    this.redis?.disconnect();
  }
}
