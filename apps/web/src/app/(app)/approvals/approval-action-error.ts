const DECISION_UNCONFIRMED = "StoryBoard couldn’t confirm your decision. Refresh Approvals to check whether your decision was saved.";

export function approvalActionError(cause: unknown, fallback = DECISION_UNCONFIRMED): string {
  const status = cause && typeof cause === "object" && "status" in cause ? cause.status : undefined;
  if (status === 401) return "Sign in to StoryBoard again, then check Approvals before trying again.";
  if (status === 403) return "You don’t have permission for this action. Ask a band owner to review the approval.";
  if (status === 429) return "Wait a minute, then refresh Approvals before trying again.";
  return fallback;
}
