import { Injectable } from "@nestjs/common";
import { RedisFixedWindowRateLimiter } from "../common/fixed-window-rate-limiter";

/**
 * One operator can chat quickly, and a Playwright pass may ask several questions
 * back to back. 60 in a minute is well above that and still stops a tight loop.
 */
export const MANAGER_ASSISTANT_RATE_LIMIT = { limit: 60, windowMs: 60_000, maxKeys: 10_000 };

@Injectable()
export class ManagerAssistantRateLimiter extends RedisFixedWindowRateLimiter {
  constructor() {
    super("assistant", MANAGER_ASSISTANT_RATE_LIMIT);
  }
}
