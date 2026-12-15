import { google, type gmail_v1 } from "googleapis";
import type { GoogleReadCredentials } from "./gmail-inbox-reader.adapter";

type TrackedDraft = { threadId: string; to: string; subject: string; since: Date };
type ThreadReader = {
  get(params: gmail_v1.Params$Resource$Users$Threads$Get, options: { timeout: number }): Promise<{ data: gmail_v1.Schema$Thread }>;
};

function createThreadReader({ clientId, clientSecret, refreshToken }: GoogleReadCredentials): ThreadReader {
  const oauth2 = new google.auth.OAuth2(clientId, clientSecret);
  oauth2.setCredentials({ refresh_token: refreshToken });
  const gmail = google.gmail({ version: "v1", auth: oauth2 });
  return { get: (params, options) => gmail.users.threads.get(params, options) };
}

/** Read a single tracked thread. No list, mailbox search, bodies or mail writes. */
export class GmailSendReader {
  constructor(private readonly threads: ThreadReader) {}

  static forGrant(grant: GoogleReadCredentials) {
    return new GmailSendReader(createThreadReader(grant));
  }

  // Sending replaces the draft message ID. Neither a missing draft nor a
  // message from the owner is proof of a send. Never fall back to mailbox search.
  async findTrackedSend(draft: TrackedDraft): Promise<Date | null> {
    const { data } = await this.threads.get({
      userId: "me", id: draft.threadId, format: "metadata",
      metadataHeaders: ["To", "Subject", "Cc", "Bcc"],
      fields: "id,messages(id,threadId,labelIds,internalDate,payload(headers(name,value)))"
    }, { timeout: 15_000 });
    const messages = data.messages ?? [];
    if (data.id !== draft.threadId || messages.some((m) => m.labelIds?.includes("DRAFT"))) return null;
    const sent = messages.filter((m) => m.labelIds?.includes("SENT"));
    const message = sent[0];
    if (sent.length !== 1 || !message?.id || message.threadId !== draft.threadId ||
        message.labelIds?.some((label) => label === "TRASH" || label === "SPAM")) return null;
    const headers = message.payload?.headers ?? [];
    const values = (name: string) => headers.filter((h) => h.name?.toLowerCase() === name).map((h) => h.value?.trim());
    const to = values("to");
    const subject = values("subject");
    if (to.length !== 1 || !to[0] || values("cc").length || values("bcc").length ||
        subject.length !== 1 || subject[0] !== draft.subject) return null;
    const address = to[0].match(/^[^<>,;@\r\n]*<([^<>,;\s]+)>$/)?.[1] ?? to[0];
    if (address.toLowerCase() !== draft.to.toLowerCase() || !/^\d+$/.test(message.internalDate ?? "")) return null;
    const at = new Date(Number(message.internalDate));
    return at >= draft.since ? at : null;
  }
}
