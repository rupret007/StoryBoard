import type { GmailAdapter, GmailDraft, GmailThreadMessage } from "../integrations/adapters/adapter.types";

const replyBodies = {
  yes: "Yes, let's book the show.",
  no: "Thanks for reaching out. We'll pass this time.",
  counter: "Could we discuss a shorter set?",
  needs_info: "Could you share a live video?",
  offered_date: "Would June 14, 2031 work for you?",
  opt_out: "Please remove us from your outreach list.",
  out_of_office: "I am out of the office.",
  unknown: "Message received."
};

type ScriptedReply = { kind: keyof typeof replyBodies; body?: string; subject?: string; fromEmail?: string; isFromUser?: boolean } &
  Partial<Pick<GmailThreadMessage, "threadId" | "headers" | "inReplyTo" | "references">>;
type Outbound = GmailDraft & { kind: "draft" | "send"; id: string; threadId: string };

export class SimulatedMailbox implements GmailAdapter {
  readonly id = "gmail";
  readonly mode = "mock";
  private sequence = 0;
  private providerAttempts = 0;
  private readonly outbound = new Map<string, Outbound[]>();
  private readonly replies = new Map<string, ScriptedReply[]>();
  private readonly received = new Map<string, GmailThreadMessage[]>();
  private readonly threads = new Map<string, string>();

  constructor() {
    if (process.env.NODE_ENV === "production") throw new Error("Simulated mailbox is dev/test only");
  }

  // Use this probe in place of a live registry to catch accidental provider calls.
  readonly providerProbe: GmailAdapter = {
    id: "gmail", mode: "real",
    draftMessage: async () => this.rejectProviderCall(),
    sendMessage: async () => this.rejectProviderCall(),
    getTrackedThread: async () => this.rejectProviderCall()
  };

  get realProviderCalls() { return this.providerAttempts; }

  private rejectProviderCall(): never {
    this.providerAttempts++;
    throw new Error("Simulated mailbox intercepted a real provider call");
  }

  messagesFor(email: string) {
    return (this.outbound.get(email.trim().toLowerCase()) ?? []).map((message) => ({ ...message }));
  }

  scriptReply(emailOrThreadId: string, reply: ScriptedReply) {
    const key = emailOrThreadId.trim().toLowerCase();
    this.replies.set(key, [...(this.replies.get(key) ?? []), { ...reply }]);
  }

  private record(input: GmailDraft, kind: Outbound["kind"]) {
    const id = `simulated-${kind}-${++this.sequence}`;
    const threadId = input.threadId ?? `${id}-thread`;
    const to = input.to.trim().toLowerCase();
    this.threads.set(threadId, to);
    this.outbound.set(to, [...(this.outbound.get(to) ?? []), { ...input, to, kind, id, threadId }]);
    return { id, threadId, rfcMessageId: `<${id}@example.com>`, preview: `To: ${to}\nSubject: ${input.subject}\n\n${input.body}` };
  }

  async draftMessage(input: GmailDraft) {
    const { id, ...result } = this.record(input, "draft");
    return { draftId: id, ...result };
  }

  async sendMessage(input: GmailDraft) {
    const { id, ...result } = this.record(input, "send");
    return { messageId: id, ...result };
  }

  async getTrackedThread(threadId: string): Promise<GmailThreadMessage[]> {
    const fromEmail = this.threads.get(threadId);
    if (!fromEmail) return [];
    const history = this.received.get(threadId) ?? [];
    const reply = this.replies.get(threadId)?.shift() ?? this.replies.get(fromEmail)?.shift();
    if (reply) history.push({
      messageId: `simulated-reply-${++this.sequence}`, threadId: reply.threadId ?? threadId,
      headers: reply.headers, inReplyTo: reply.inReplyTo, references: reply.references, fromEmail: reply.fromEmail ?? fromEmail,
      receivedAt: new Date().toISOString(), isFromUser: reply.isFromUser ?? false,
      subject: reply.subject, bodyText: reply.body ?? replyBodies[reply.kind]
    });
    this.received.set(threadId, history);
    return history.map((message) => ({ ...message }));
  }
}
