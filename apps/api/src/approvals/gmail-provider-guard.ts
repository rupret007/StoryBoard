import { BadRequestException } from "@nestjs/common";

const GMAIL_ACTIONS = new Set(["outbound_email_batch", "outbound_email_send_batch"]);

/** True when the deployment refuses to run Gmail approvals against the mock adapter. */
export function gmailRealRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOOKING_GMAIL_REQUIRE_REAL === "true";
}

/**
 * Fail closed before any delivery row is touched: when real Gmail is required and the
 * band has no connected Gmail, executing would only simulate drafts or sends while
 * recording recipients as drafted/sent.
 */
export function assertGmailProviderReady(
  actionType: string,
  gmailMode: string,
  requireReal: boolean
): void {
  if (!requireReal || !GMAIL_ACTIONS.has(actionType) || gmailMode === "real") return;
  throw new BadRequestException(
    "Gmail is not connected for this band. Connect Gmail, then execute again. Nothing was sent."
  );
}
