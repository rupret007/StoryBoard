/** `security` mail never carries unsubscribe headers. Every other category does. */
export const SYSTEM_MAIL_CATEGORIES = ["security", "invite", "product_updates", "weekly_digest"] as const;
export type SystemMailCategory = (typeof SYSTEM_MAIL_CATEGORIES)[number];

export type SystemMailMessage = {
  to: string;
  subject: string;
  text: string;
  category: SystemMailCategory;
  /** When set, the operator preference gates the send and supplies the unsubscribe token. */
  operatorId?: string | null;
};

export type SystemMailEnvelope = {
  from: string;
  to: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
};

export type SystemMailSendResult =
  | { status: "sent"; adapter: "mock" | "http"; providerMessageId?: string }
  | { status: "suppressed"; reason: "unsubscribed" }
  | { status: "disabled"; reason: "not_configured" }
  | { status: "failed"; adapter: "http" | "mock"; reason: string };

export interface SystemMailAdapter {
  readonly kind: "mock" | "http";
  send(envelope: SystemMailEnvelope): Promise<{ providerMessageId?: string }>;
}
