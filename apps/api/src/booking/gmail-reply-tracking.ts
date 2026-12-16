import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client";
import { googleMailboxId } from "../integrations/google-mailbox-identity";
import { GOOGLE_CONNECTION_PROVIDER } from "../integrations/google-oauth.constants";
import type { GmailReplyTracking } from "../integrations/adapters/adapter.types";

/** Read only saved provenance. Older approvals may have no sender information. */
export function savedGmailReplyTracking(payload: unknown): GmailReplyTracking | null {
  if (!payload || typeof payload !== "object" || !("executionResult" in payload)) return null;
  const result = payload.executionResult;
  if (!result || typeof result !== "object" || !("gmailReplyTracking" in result)) return null;
  const tracking = result.gmailReplyTracking;
  if (!tracking || typeof tracking !== "object" || !("kind" in tracking)) return null;
  if (tracking.kind === "manual" || tracking.kind === "untracked") return { kind: tracking.kind };
  if (tracking.kind === "band" && "mailboxId" in tracking && typeof tracking.mailboxId === "string" && tracking.mailboxId) {
    return { kind: "band", mailboxId: tracking.mailboxId };
  }
  return null;
}

function hasInvalidTracking(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("executionResult" in payload)) return false;
  const result = payload.executionResult;
  return !!result && typeof result === "object" && "gmailReplyTracking" in result && !savedGmailReplyTracking(payload);
}

/** Sync reads only the same verified band mailbox. Legacy threads can be checked as before. */
export function canTrackGmailReply(payload: unknown, current?: GmailReplyTracking): boolean {
  if (hasInvalidTracking(payload)) return false;
  const saved = savedGmailReplyTracking(payload);
  if (!saved) return !current || current.kind === "band" || current.kind === "unverified_band";
  return saved.kind === "band" && current?.kind === "band" && saved.mailboxId === current.mailboxId;
}

/** Personal sends require a manual check. Untracked legacy and mock workflows remain compatible. */
export function canFollowUpWithGmail(payload: unknown, current?: GmailReplyTracking, checkedMailboxId?: string): boolean {
  if (hasInvalidTracking(payload) || current?.kind === "manual" || current?.kind === "unverified_band") return false;
  const saved = savedGmailReplyTracking(payload);
  if (!saved) return !current || (current.kind === "band" && !!checkedMailboxId && current.mailboxId === checkedMailboxId);
  if (saved.kind === "manual") return false;
  if (saved.kind !== "band") return false;
  return current?.kind === "band" && saved.mailboxId === current.mailboxId;
}

/** Read the selected sender without accessing any mailbox or stored secrets. */
export async function selectedGmailTracking(
  db: Pick<Prisma.TransactionClient, "personalGoogleConnection" | "integrationConnection">,
  artistId: string, operatorId?: string | null
): Promise<GmailReplyTracking | undefined> {
  const [personal, band] = await Promise.all([
    operatorId ? db.personalGoogleConnection.findUnique({
      where: { artistId_operatorId: { artistId, operatorId } }, select: { useForSending: true }
    }) : null,
    db.integrationConnection.findUnique({
      where: { artistId_provider: { artistId, provider: GOOGLE_CONNECTION_PROVIDER } },
      select: { status: true, accountLabel: true }
    })
  ]);
  if (personal?.useForSending) return { kind: "manual" };
  const mailboxId = band?.status === "active" ? googleMailboxId(band.accountLabel) : null;
  return mailboxId ? { kind: "band", mailboxId } : band?.status === "active" ? { kind: "unverified_band" } : undefined;
}

/** A tracked quiet-venue reply must remain in the mailbox used to check it. */
export async function assertQuietNudgeMailbox(
  db: Prisma.TransactionClient, artistId: string, opportunityId: string, tracking?: GmailReplyTracking, threadId?: string
) {
  if (!tracking) return;
  const reply = await db.bookingReply.findFirst({
    where: { artistId, opportunityId, ...(threadId ? { providerThreadId: threadId } : {}) }, orderBy: [{ receivedAt: "desc" }, { id: "asc" }],
    select: { analysisMode: true, delivery: { select: { approval: { select: { payload: true } } } } }
  });
  if (reply && !threadId && reply.analysisMode === "logged") return;
  if (!reply || !threadId || reply.analysisMode === "logged" || !reply.delivery ||
      !canFollowUpWithGmail(reply.delivery.approval.payload, tracking)) {
    throw new BadRequestException("The original reply mailbox cannot be verified. Check the original mailbox and follow up manually. Nothing was prepared or sent.");
  }
}
