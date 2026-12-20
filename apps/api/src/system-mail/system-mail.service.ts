import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { HttpSystemMailAdapter, SystemMailHttpError } from "./http-system-mail.adapter";
import { MockSystemMailAdapter } from "./mock-system-mail.adapter";
import { NotificationPreferenceService } from "./notification-preference.service";
import { buildUnsubscribeHeaders } from "./system-mail-headers";
import type { SystemMailAdapter, SystemMailMessage, SystemMailSendResult } from "./system-mail.types";

const FALLBACK_FROM = "no-reply@bandduder.invalid";

function loopbackMailUrl(url: string | undefined) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

/**
 * Production may call a configured HTTPS provider. Development and tests stay
 * on the in-memory mock unless the URL is loopback, so a leftover .env cannot
 * send a real message from a laptop or CI.
 */
export function createSystemMailAdapter(env: { nodeEnv: string; url?: string | undefined; token?: string | undefined; from?: string | undefined }): SystemMailAdapter | null {
  const configured = Boolean(env.url && env.token && env.from);
  if (configured && (env.nodeEnv === "production" || loopbackMailUrl(env.url))) {
    return new HttpSystemMailAdapter({ url: env.url!, token: env.token! });
  }
  return env.nodeEnv === "production" ? null : new MockSystemMailAdapter();
}

/**
 * BandDuder's own system email. It never touches a band's Gmail adapters or
 * the approval flow, and it is a safe no-op when production is unconfigured.
 */
@Injectable()
export class SystemMailService {
  private readonly logger = new Logger(SystemMailService.name);
  private readonly adapter: SystemMailAdapter | null;

  constructor(private readonly config: ConfigService, private readonly preferences: NotificationPreferenceService) {
    this.adapter = createSystemMailAdapter({
      nodeEnv: this.config.get<string>("NODE_ENV") ?? "development",
      url: this.config.get<string>("SYSTEM_MAIL_HTTP_URL"),
      token: this.config.get<string>("SYSTEM_MAIL_HTTP_TOKEN"),
      from: this.config.get<string>("SYSTEM_MAIL_FROM")
    });
  }

  isEnabled() {
    return this.adapter !== null;
  }

  /** Test and development helper. Null unless the mock adapter is active. */
  mockOutbox() {
    return this.adapter instanceof MockSystemMailAdapter ? this.adapter.outbox() : null;
  }

  private fromAddress() {
    return this.config.get<string>("SYSTEM_MAIL_FROM") || FALLBACK_FROM;
  }

  async send(message: SystemMailMessage): Promise<SystemMailSendResult> {
    if (!this.adapter) return { status: "disabled", reason: "not_configured" };
    const to = message.to.trim();
    if (!/^[^@\s,;<>]+@[^@\s,;<>]+$/.test(to)) return { status: "failed", adapter: this.adapter.kind, reason: "Invalid recipient" };
    try {
      const optionalMail = message.category === "product_updates" || message.category === "weekly_digest";
      if (optionalMail && !message.operatorId) {
        return { status: "failed", adapter: this.adapter.kind, reason: "Operator is required for optional mail" };
      }
      if (message.operatorId && !(await this.preferences.allows(message.operatorId, message.category))) {
        return { status: "suppressed", reason: "unsubscribed" };
      }
      const from = this.fromAddress();
      let unsubscribeUrl: string | null = null;
      if (optionalMail && message.operatorId) {
        const token = await this.preferences.unsubscribeTokenFor(message.operatorId);
        unsubscribeUrl = `${this.config.getOrThrow<string>("API_URL").replace(/\/$/, "")}/public/unsubscribe?token=${encodeURIComponent(token)}`;
      }
      const headers = buildUnsubscribeHeaders({ category: message.category, unsubscribeUrl, fallbackMailto: from });
      const sent = await this.adapter.send({ from, to, subject: message.subject.replace(/[\r\n]+/g, " ").slice(0, 200), text: message.text, headers });
      return { status: "sent", adapter: this.adapter.kind, ...(sent.providerMessageId ? { providerMessageId: sent.providerMessageId } : {}) };
    } catch (error) {
      this.logger.warn(`System mail delivery failed (${message.category}): ${error instanceof Error ? error.name : "error"}`);
      return { status: "failed", adapter: this.adapter.kind, reason: error instanceof SystemMailHttpError ? error.message : "Delivery failed" };
    }
  }
}
