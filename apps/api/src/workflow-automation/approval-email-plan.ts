/**
 * Which approval events earn an email draft in the owners' mailboxes.
 *
 * The in-app notification still fires for every event. An email draft is only
 * worth the clutter when it tells someone something they did not just do
 * themselves: a new approval is waiting, or an execution failed. Approving,
 * rejecting and executing are done by a person looking at the screen, so a
 * draft about them only fills Drafts. Preparing a whole campaign at once
 * creates one approval per venue, so "created" is limited to one draft per
 * burst, and that draft says how many are waiting.
 */

/** One "new approval" email draft per band in this window. */
export const APPROVAL_CREATED_EMAIL_WINDOW_MS = 30 * 60_000;

export type ApprovalEmailPlan = "send" | "once_per_burst" | "none";

export function approvalEmailPlan(event: string): ApprovalEmailPlan {
  if (event === "failed") return "send";
  if (event === "approved" || event === "rejected" || event === "executed") return "none";
  // "created" and any unknown event are treated as a new approval.
  return "once_per_burst";
}

export type ApprovalEmailPlanDeps = {
  /** True when a "new approval" email draft was already made for this band inside the window. */
  recentCreatedDraft: () => Promise<boolean>;
  /** How many approvals are waiting on a decision right now. */
  pendingCount: () => Promise<number>;
};

export type ApprovalEmailDecision =
  | { send: false; reason: "event_not_emailed" | "already_drafted_this_burst" }
  | { send: true; subject: string; body: string };

export async function decideApprovalEmail(
  event: string,
  copy: { title: string; body: string },
  deps: ApprovalEmailPlanDeps
): Promise<ApprovalEmailDecision> {
  const plan = approvalEmailPlan(event);
  if (plan === "none") return { send: false, reason: "event_not_emailed" };
  if (plan === "send") return { send: true, subject: copy.title, body: copy.body };
  if (await deps.recentCreatedDraft()) return { send: false, reason: "already_drafted_this_burst" };
  const waiting = await deps.pendingCount();
  if (waiting <= 1) return { send: true, subject: copy.title, body: copy.body };
  return {
    send: true,
    subject: `${waiting} approvals are waiting for your decision`,
    body: `${waiting} approvals are waiting for a decision in StoryBoard. The newest is: ${copy.title.replace(/^New approval: /, "")}. Open Approvals to review them.`
  };
}
