import { google } from "googleapis";
import type { GmailAdapter, GmailDraft, GmailThreadMessage } from "../adapter.types";

type GmailPart = { mimeType?: string | null; body?: { data?: string | null } | null; parts?: GmailPart[] | null };
const GOOGLE_REQUEST_TIMEOUT_MS = 30_000;

/** True when a header value could start a new header line (CR, LF, NUL, or any other control character). */
function hasHeaderBreak(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Replace every control character (including a bare CR) with a space, then collapse and trim. */
export function flattenHeaderText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? " " : value[i]!;
  }
  return out.replace(/ +/g, " ").trim();
}

export class UnsafeEmailHeaderError extends Error {
  constructor(header: string) {
    super(`The ${header} header contains a line break or control character, so this email was not built. Nothing was sent.`);
    this.name = "UnsafeEmailHeaderError";
  }
}

/**
 * Builds the raw message. To, In-Reply-To, and caller-supplied headers come
 * from stored contacts, inbound mail, or list-unsubscribe fields, so a value
 * with a line break could inject extra headers (for example a hidden Bcc).
 * Those are refused outright instead of cleaned. Subject has every control
 * character stripped (including a bare CR) so it cannot start a new header.
 */
export function rfc822(draft: GmailDraft): string {
  if (hasHeaderBreak(draft.to.trim())) throw new UnsafeEmailHeaderError("To");
  if (draft.inReplyTo && hasHeaderBreak(draft.inReplyTo)) throw new UnsafeEmailHeaderError("In-Reply-To");
  for (const [name, value] of Object.entries(draft.headers ?? {})) {
    if (hasHeaderBreak(name) || hasHeaderBreak(value)) throw new UnsafeEmailHeaderError("custom");
  }
  // Subject and other free-text headers: strip every control character (a
  // bare CR used to survive the old /\r?\n/ replace and reach the header line).
  const subject = flattenHeaderText(draft.subject);
  const body = draft.body.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
  return [
    `To: ${draft.to.trim()}`,
    `Subject: ${subject}`,
    ...(draft.inReplyTo ? [`In-Reply-To: ${draft.inReplyTo}`, `References: ${draft.inReplyTo}`] : []),
    ...Object.entries(draft.headers ?? {})
      .filter(([name, value]) => /^List-Unsubscribe(?:-Post)?$/i.test(name) && value.length > 0 && !/[^ -~]/.test(value))
      .map(([name, value]) => `${name}: ${value}`),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body
  ].join("\r\n");
}

export class RealGmailAdapter implements GmailAdapter {
  readonly id = "gmail" as const;
  readonly mode = "real" as const;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly refreshToken: string
  ) {}

  async draftMessage(input: GmailDraft) {
    const oauth2 = new google.auth.OAuth2(this.clientId, this.clientSecret);
    oauth2.setCredentials({ refresh_token: this.refreshToken });
    const gmail = google.gmail({ version: "v1", auth: oauth2 });
    const raw = Buffer.from(rfc822(input), "utf8").toString("base64url");
    const res = await gmail.users.drafts.create(
      {
        userId: "me",
        requestBody: { message: { raw, ...(input.threadId ? { threadId: input.threadId } : {}) } }
      },
      { timeout: GOOGLE_REQUEST_TIMEOUT_MS }
    );
    const draftId = res.data.id ?? "unknown";
    const preview = `To: ${input.to}\nSubject: ${input.subject}\n\n${input.body}`;
    return { draftId, messageId: res.data.message?.id ?? undefined, threadId: res.data.message?.threadId ?? undefined, preview };
  }

  async sendMessage(input: GmailDraft): Promise<{ messageId: string; threadId?: string | undefined; preview: string }> {
    const oauth2 = new google.auth.OAuth2(this.clientId, this.clientSecret);
    oauth2.setCredentials({ refresh_token: this.refreshToken });
    const gmail = google.gmail({ version: "v1", auth: oauth2 });
    const raw = Buffer.from(rfc822(input), "utf8").toString("base64url");
    const res = await gmail.users.messages.send(
      { userId: "me", requestBody: { raw, ...(input.threadId ? { threadId: input.threadId } : {}) } },
      { timeout: GOOGLE_REQUEST_TIMEOUT_MS, retry: false }
    );
    return {
      messageId: res.data.id ?? "unknown",
      threadId: res.data.threadId ?? undefined,
      preview: `To: ${input.to}\nSubject: ${input.subject}\n\n${input.body}`
    };
  }

  async getTrackedThread(threadId: string): Promise<GmailThreadMessage[]> {
    const oauth2 = new google.auth.OAuth2(this.clientId, this.clientSecret);
    oauth2.setCredentials({ refresh_token: this.refreshToken });
    const gmail = google.gmail({ version: "v1", auth: oauth2 });
    const profile = await gmail.users.getProfile(
      { userId: "me" },
      { timeout: GOOGLE_REQUEST_TIMEOUT_MS }
    );
    const userEmail = profile.data.emailAddress?.toLowerCase();
    const result = await gmail.users.threads.get(
      { userId: "me", id: threadId, format: "full" },
      { timeout: GOOGLE_REQUEST_TIMEOUT_MS }
    );
    const header = (headers: { name?: string | null; value?: string | null }[] | undefined, name: string) =>
      headers?.find((item) => item.name?.toLowerCase() === name.toLowerCase())?.value ?? undefined;
    const bodyText = (part: GmailPart | null | undefined): string | undefined => {
      if (part?.mimeType === "text/plain" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
      for (const child of part?.parts ?? []) { const found = bodyText(child); if (found) return found; }
      return undefined;
    };
    return (result.data.messages ?? []).flatMap((message): GmailThreadMessage[] => {
      if (!message.id || !message.threadId) return [];
      const headers = message.payload?.headers;
      const from = header(headers, "From") ?? "";
      const match = from.match(/^(?:\s*"?([^"<]+)"?\s*)?<([^>]+)>$/);
      const fromEmail = (match?.[2] ?? from).trim().toLowerCase();
      return [{
        messageId: message.id,
        threadId: message.threadId,
        ...(header(headers, "Message-ID") ? { rfcMessageId: header(headers, "Message-ID") } : {}),
        fromEmail,
        headers: Object.fromEntries(["reply-to", "cc"].flatMap(name => {
          const values = headers?.filter(h => h.name?.toLowerCase() === name).map(h => h.value).filter(Boolean);
          return values?.length ? [[name, values.join(", ")]] : [];
        })),
        ...(match?.[1]?.trim() ? { fromName: match[1].trim() } : {}),
        ...(header(headers, "Subject") ? { subject: header(headers, "Subject") } : {}),
        ...(message.snippet ? { snippet: message.snippet.slice(0, 500) } : {}),
        ...(bodyText(message.payload) ? { bodyText: bodyText(message.payload) } : {}),
        receivedAt: new Date(Number(message.internalDate ?? Date.now())).toISOString(),
        isFromUser: message.labelIds?.includes("SENT") === true || message.labelIds?.includes("DRAFT") === true ||
          Boolean(userEmail && fromEmail === userEmail)
      }];
    });
  }
}
