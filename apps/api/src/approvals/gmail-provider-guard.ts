import { BadRequestException } from "@nestjs/common";

const GMAIL_ACTIONS = new Set(["outbound_email_batch", "outbound_email_send_batch"]);

export type GmailCredentialSource = "artist" | "env" | "mock";

export type GmailReadiness = {
  mode: string;
  source: GmailCredentialSource;
};

/** True when the deployment refuses to run Gmail approvals against anything but the band's own connection. */
export function gmailRealRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOOKING_GMAIL_REQUIRE_REAL === "true";
}

/**
 * `real` Gmail is not enough: a deployment-wide GOOGLE_OAUTH_REFRESH_TOKEN also
 * produces mode "real" (scopes: null) for every band. Only an active per-band
 * Google connection may send or draft.
 */
export function classifyGmailSource(artistConnectionReady: boolean, gmailMode: string): GmailCredentialSource {
  if (gmailMode === "real" && artistConnectionReady) return "artist";
  if (gmailMode === "real") return "env";
  return "mock";
}

/**
 * Fail closed before any delivery row is touched: when real Gmail is required and the
 * band has no connected Gmail of its own, executing would send through a shared mailbox
 * or only simulate drafts/sends while recording recipients as drafted/sent.
 */
export function assertGmailProviderReady(
  actionType: string,
  readiness: GmailReadiness,
  requireReal: boolean
): void {
  if (!requireReal || !GMAIL_ACTIONS.has(actionType) || readiness.source === "artist") return;
  throw new BadRequestException(
    "Gmail is not connected for this band. Connect Gmail, then execute again. Nothing was sent."
  );
}
