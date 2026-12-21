import { RedisFixedWindowRateLimiter } from "../common/fixed-window-rate-limiter";

export class RoutineRateLimiter extends RedisFixedWindowRateLimiter {
  constructor() {
    super("band-routines", { limit: 20, windowMs: 60_000, maxKeys: 10_000 });
  }
}
