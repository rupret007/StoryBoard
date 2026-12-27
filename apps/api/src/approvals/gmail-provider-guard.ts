import { BadRequestException } from "@nestjs/common";
import { GMAIL_NOT_CONNECTED } from "@storyboard/shared";

const GMAIL_ACTIONS = new Set(["outbound_email_batch", "outbound_email_send_batch"]);
const GMAIL_REJECTION_STATUSES = new Set([400, 401, 403, 404, 429]);

/** An explicit client rejection leaves no message to resend. A missing response or server error is uncertain. */
export function isConfirmedGmailRejection(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("response" in error)) return false;
  const response = error.response as { status?: number; data?: { error?: unknown } } | undefined;
  const status = response?.status;
  const detail = response?.data?.error;
  if (status === 400 && detail === "invalid_grant") return true;
  return status !== undefined && GMAIL_REJECTION_STATUSES.has(status) &&
    detail !== null && typeof detail === "object" && "code" in detail && detail.code === status;
}

/** Keep provider details out of persisted results and distinguish safe failures from uncertain sends. */
export function classifyGmailDeliveryFailure(error: unknown): { status: "failed" | "unknown"; error: string } {
  return isConfirmedGmailRejection(error)
    ? { status: "failed", error: "Gmail rejected this email." }
    : { status: "unknown", error: "Gmail did not confirm this email was sent." };
}

export type GmailCredentialSource = "artist" | "env" | "mock";

export type GmailReadiness = {
  mode: string;
  source: GmailCredentialSource;
  /** A venue pitch, see isVenuePitch. */
  pitch?: boolean;
  simulation?: boolean;
};

/** A campaign pitch, one of its follow-ups, or a pitch Duder prepared when asked to draft venue outreach. */
export function isVenuePitch(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const saved = payload as { campaign?: unknown; followUp?: unknown; proposedInCommand?: unknown };
  return Boolean(saved.campaign || saved.followUp) || saved.proposedInCommand === true;
}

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
 * Fail closed before any delivery row is touched: when the band has no connected Gmail
 * of its own, approving or executing would send through a shared mailbox or only
 * simulate drafts/sends while recording recipients as drafted/sent. Only an explicit
 * non-production simulation may proceed.
 */
export function assertGmailProviderReady(
  actionType: string,
  readiness: GmailReadiness,
  requireReal: boolean
): void {
  if (!GMAIL_ACTIONS.has(actionType) || readiness.source === "artist") return;
  // A mock receipt would mark a real email as drafted or sent, whatever kind it is.
  const simulated = readiness.simulation && readiness.mode === "mock" && process.env.NODE_ENV !== "production";
  if (!requireReal && simulated) return;
  throw new BadRequestException(readiness.pitch
    ? GMAIL_NOT_CONNECTED
    : "Gmail is not connected for this band. Connect Gmail, then try again. Nothing was sent.");
}

/**
 * A band that connected Gmail for reading only still has a stored grant, but
 * the adapter is mock because compose is missing. Executing must not record a
 * successful draft.
 */
export function assertReadonlyGrantDoesNotSimulate(
  actionType: string,
  readiness: GmailReadiness,
  artistConnectionReady: boolean
): void {
  if (!GMAIL_ACTIONS.has(actionType) || !artistConnectionReady || readiness.mode === "real") return;
  throw new BadRequestException(
    "Gmail is connected for reading only, so this was not drafted. Nothing was sent."
  );
}
