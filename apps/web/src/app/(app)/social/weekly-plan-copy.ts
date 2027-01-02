import type { SocialWeeklyPlanView } from "@storyboard/shared";

// Keep the same label on both tabs when a filename was withheld from the plan.
export function weeklyItemCopy(title: string, idea: string, index: number) {
  const filename = /^Saved (?:photo|video) "(.+)"/.exec(idea)?.[1];
  const unnamed = !filename && (title === "Saved photo" || title === "Saved video");
  const hasNote = idea !== "Draft idea only. Nothing is posted.";
  return {
    title: filename ?? (unnamed ? `${title} ${index + 1} (filename unavailable)` : title),
    detail: hasNote && !filename ? idea : null,
    hasNote
  };
}

export function weeklyPlanStatus(status: SocialWeeklyPlanView["status"]) {
  if (status === "approved") return "Plan approved";
  if (status === "pending_approval") return "Waiting for approval";
  return "Needs approval";
}
