import type { SocialWeeklyPlanView } from "@storyboard/shared";

// Saved media ideas include the filename in quotes. Older plans may only have a title.
export function savedMediaName(idea: string) {
  return /^Saved (?:photo|video) "(.+)"/.exec(idea)?.[1];
}

export function weeklyPlanStatus(status: SocialWeeklyPlanView["status"]) {
  if (status === "approved") return "Plan approved";
  if (status === "pending_approval") return "Waiting for approval";
  return "Needs approval";
}
