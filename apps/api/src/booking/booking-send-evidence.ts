import { savedGmailReplyTracking } from "./gmail-reply-tracking";

type Delivery = {
  status: string;
  sentAt: Date | null;
  providerMessageId: string | null;
  approval: { artistId: string; status: string; actionType: string; payload: unknown };
};

type Receipt = "verified" | "simulation" | "unconfirmed" | null;

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Inspect only the saved envelope. Each recipient has a distinct draft, even in one approval. */
export function bookingSendEvidence(delivery: Delivery, artistId: string, campaignId: string, recipientId: string) {
  const { approval } = delivery;
  const payload = fields(approval.artistId === artistId ? approval.payload : null);
  const batch = fields(payload.followUp ?? payload.campaign);
  const recipients = batch.recipients;
  const drafts = payload.drafts;
  let address: string | null = null;
  if (batch.campaignId === campaignId && campaignId && !(payload.followUp && payload.campaign) &&
      Array.isArray(recipients) && Array.isArray(drafts) && recipients.length === drafts.length) {
    const matches = (row: unknown) => fields(row).recipientId === recipientId;
    const index = recipients.findIndex(matches);
    if (index >= 0 && recipients.findLastIndex(matches) === index) {
      const to = fields(fields(drafts[index]).message).to;
      if (typeof to === "string" && to.trim()) address = to.trim();
    }
  }
  const evidence = (receipt: Receipt, mailboxId: string | null = null) => ({ address, receipt, mailboxId });
  if (delivery.status !== "sent") return evidence(null);
  const result = fields(payload.executionResult);
  if (result.gmailMode === "mock") return evidence("simulation");
  const message = delivery.providerMessageId;
  if (!address || !delivery.sentAt || !message?.trim() || approval.actionType !== "outbound_email_send_batch" ||
      batch.deliveryMode !== "send_on_execution" || result.gmailMode !== "real" ||
      !Array.isArray(drafts) || !Array.isArray(result.sent) || result.sent.length > 25 || result.sent.length !== drafts.length) {
    return evidence("unconfirmed");
  }
  // A partial failure can still contain a genuine success. Require exactly one
  // matching result and never borrow a sibling recipient's message.
  const results = result.sent.map(fields);
  const matches = results.filter(row => row.recipientId === recipientId || row.messageId === message);
  const [match] = matches;
  const partial = results.some(row => row.status === "failed" || row.status === "unknown");
  if (approval.status !== (partial ? "failed" : "executed") || matches.length !== 1 ||
      match?.recipientId !== recipientId || match.messageId !== message || match.status !== "sent") {
    return evidence("unconfirmed");
  }
  const tracking = savedGmailReplyTracking(payload);
  return evidence("verified", tracking?.kind === "band" ? tracking.mailboxId : null);
}
