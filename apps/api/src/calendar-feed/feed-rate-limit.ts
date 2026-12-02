import { Injectable } from "@nestjs/common";

export type FeedRateLimitOptions = { limit: number; windowMs: number; maxKeys: number; now?: () => number };

/** Defaults: generous for calendar apps (they poll every 5+ minutes), tight enough to stop floods. */
export const CALENDAR_FEED_RATE_LIMIT: FeedRateLimitOptions = { limit: 120, windowMs: 10 * 60_000, maxKeys: 10_000 };

/**
 * In-memory fixed-window limiter keyed by client address. No dependency, per API process.
 * Fails closed: an unknown key, a full table that cannot be pruned, or any internal error denies the request.
 */
export class FeedRateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private readonly now: () => number;

  constructor(private readonly options: FeedRateLimitOptions) {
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

@Injectable()
export class CalendarFeedRateLimiter extends FeedRateLimiter {
  constructor() {
    super(CALENDAR_FEED_RATE_LIMIT);
  }
}
