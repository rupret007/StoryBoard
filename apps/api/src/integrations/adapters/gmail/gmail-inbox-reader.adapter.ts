import { google } from "googleapis";
import { INBOX_READER_BODY_CHARS } from "@storyboard/shared";

/** One recent message as the inbox reader sees it. Held in memory only. */
export type InboxReaderMessage = {
  messageId: string;
  threadId: string;
  fromEmail: string;
  fromName?: string | undefined;
  subject: string;
  /** Plain-text body (or the snippet), capped at INBOX_READER_BODY_CHARS. */
  bodyText: string;
  receivedAt: string;
  /** Allowlisted, lowercased headers used only to spot automatic and bulk mail. */
  headers: Record<string, string>;
  fromUser: boolean;
};

/**
 * The whole surface of the inbox reader: list and read. There is no send,
 * draft, modify, label, trash or mark-read method, so reading cannot change
 * the mailbox.
 */
export interface InboxReaderAdapter {
  readonly mode: "gmail" | "fixtures";
  listRecent(input: { windowDays: number; limit: number }): Promise<InboxReaderMessage[]>;
  getMessage(messageId: string): Promise<InboxReaderMessage | null>;
}

type GmailPart = {
  mimeType?: string | null;
  headers?: { name?: string | null; value?: string | null }[] | null;
  body?: { data?: string | null } | null;
  parts?: GmailPart[] | null;
};
type GmailApiMessage = {
  id?: string | null;
  threadId?: string | null;
  labelIds?: string[] | null;
  snippet?: string | null;
  internalDate?: string | null;
  payload?: GmailPart | null;
};
type RequestOptions = { timeout: number; retry?: boolean };

/** Only the two read calls the reader may make. */
export type GmailReadOnlyClient = {
  users: {
    messages: {
      list(params: { userId: "me"; q: string; maxResults: number; includeSpamTrash: false }, options: RequestOptions): Promise<{ data: { messages?: { id?: string | null }[] | null } }>;
      get(params: { userId: "me"; id: string; format: "full"; fields: string }, options: RequestOptions): Promise<{ data: GmailApiMessage }>;
    };
  };
};

export type GoogleReadCredentials = { clientId: string; clientSecret: string; refreshToken: string };
export type GmailReadOnlyClientFactory = (credentials: GoogleReadCredentials) => GmailReadOnlyClient;

const REQUEST_TIMEOUT_MS = 15_000;
const FETCH_CONCURRENCY = 5;
const KEPT_HEADERS = new Set([
  "from", "subject", "list-unsubscribe", "list-id", "precedence", "auto-submitted", "x-autoreply", "x-autorespond",
  "x-failed-recipients", "content-type"
]);
/** Partial response: ids, labels, snippet, time, headers and text parts. Attachment bytes are never requested. */
const MESSAGE_FIELDS = "id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers(name,value),body/data,parts(mimeType,body/data,parts(mimeType,body/data,parts(mimeType,body/data))))";

export function inboxSearchQuery(windowDays: number) {
  const days = Math.min(Math.max(Math.trunc(windowDays), 1), 90);
  return `newer_than:${days}d -in:sent -in:drafts -in:chats -in:spam -in:trash -category:promotions -category:social -category:forums`;
}

const defaultClientFactory: GmailReadOnlyClientFactory = ({ clientId, clientSecret, refreshToken }) => {
  const oauth2 = new google.auth.OAuth2(clientId, clientSecret);
  oauth2.setCredentials({ refresh_token: refreshToken });
  const gmail = google.gmail({ version: "v1", auth: oauth2 });
  return {
    users: {
      messages: {
        list: async (params, options) => ({ data: (await gmail.users.messages.list(params, options)).data as { messages?: { id?: string | null }[] | null } }),
        get: async (params, options) => ({ data: (await gmail.users.messages.get(params, options)).data as GmailApiMessage })
      }
    }
  };
};

function decodeEntities(text: string) {
  return text.replace(/&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function plainText(part: GmailPart | null | undefined): string | undefined {
  if (part?.mimeType === "text/plain" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  for (const child of part?.parts ?? []) {
    const found = plainText(child);
    if (found) return found;
  }
  return undefined;
}

export function toInboxReaderMessage(message: GmailApiMessage): InboxReaderMessage | null {
  if (!message.id || !message.threadId) return null;
  const headers: Record<string, string> = {};
  for (const header of message.payload?.headers ?? []) {
    const name = header.name?.toLowerCase();
    if (name && KEPT_HEADERS.has(name) && typeof header.value === "string" && !(name in headers)) headers[name] = header.value.slice(0, 500);
  }
  const from = headers.from ?? "";
  const match = from.match(/^(?:\s*"?([^"<]+)"?\s*)?<([^>]+)>$/);
  const fromName = match?.[1]?.trim();
  const labels = message.labelIds ?? [];
  return {
    messageId: message.id,
    threadId: message.threadId,
    fromEmail: (match?.[2] ?? from).trim().toLowerCase(),
    ...(fromName ? { fromName } : {}),
    subject: headers.subject ?? "",
    bodyText: (plainText(message.payload) ?? decodeEntities(message.snippet ?? "")).slice(0, INBOX_READER_BODY_CHARS),
    receivedAt: new Date(Number(message.internalDate ?? Date.now())).toISOString(),
    headers,
    fromUser: labels.includes("SENT") || labels.includes("DRAFT")
  };
}

export class RealGmailInboxReader implements InboxReaderAdapter {
  readonly mode = "gmail" as const;
  private readonly client: GmailReadOnlyClient;

  constructor(credentials: GoogleReadCredentials, clientFactory: GmailReadOnlyClientFactory = defaultClientFactory) {
    this.client = clientFactory(credentials);
  }

  async listRecent({ windowDays, limit }: { windowDays: number; limit: number }) {
    const listed = await this.client.users.messages.list(
      { userId: "me", q: inboxSearchQuery(windowDays), maxResults: Math.min(Math.max(Math.trunc(limit), 1), 50), includeSpamTrash: false },
      { timeout: REQUEST_TIMEOUT_MS }
    );
    const ids = (listed.data.messages ?? []).flatMap((row) => (row.id ? [row.id] : [])).slice(0, limit);
    const out: InboxReaderMessage[] = [];
    for (let index = 0; index < ids.length; index += FETCH_CONCURRENCY) {
      const batch = await Promise.all(ids.slice(index, index + FETCH_CONCURRENCY).map((id) => this.getMessage(id)));
      for (const message of batch) if (message) out.push(message);
    }
    return out;
  }

  async getMessage(messageId: string) {
    const result = await this.client.users.messages.get(
      { userId: "me", id: messageId, format: "full", fields: MESSAGE_FIELDS },
      { timeout: REQUEST_TIMEOUT_MS }
    );
    return toInboxReaderMessage(result.data);
  }
}

/**
 * Revokes the band's Google grant at Google. Google cannot drop one scope from
 * a grant, so this removes read access together with every other scope.
 */
export async function revokeGoogleGrant({ clientId, clientSecret, refreshToken }: GoogleReadCredentials) {
  const oauth2 = new google.auth.OAuth2(clientId, clientSecret);
  await oauth2.revokeToken(refreshToken);
}
