import { bandToday } from "@storyboard/shared";
import { z } from "zod";

const promotionReview = z.object({
  kit: z.object({
    timezone: z.string(),
    steps: z.array(z.object({ key: z.string(), dueOn: z.iso.date() }))
  })
});

// Check the dates in the actual request, including reviews saved before campaignDates existed.
// Keep the post-show thank-you available even when the band confirms the show late.
export function promotionDatesExpired(payload: unknown, now: Date) {
  const review = promotionReview.safeParse(payload);
  if (!review.success) return true;
  const { timezone, steps } = review.data.kit;
  const today = bandToday(now, timezone);
  return steps.some(step => step.key !== "thank" && step.dueOn < today);
}
