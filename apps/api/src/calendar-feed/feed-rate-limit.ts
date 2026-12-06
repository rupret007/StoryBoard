import { Injectable } from "@nestjs/common";
import { FixedWindowRateLimiter } from "../common/fixed-window-rate-limiter";

/** Calendar clients usually poll every five minutes or more. */
export const CALENDAR_FEED_RATE_LIMIT = { limit: 120, windowMs: 10 * 60_000, maxKeys: 10_000 };

@Injectable()
export class CalendarFeedRateLimiter extends FixedWindowRateLimiter {
  constructor() {
    super(CALENDAR_FEED_RATE_LIMIT);
  }
}
