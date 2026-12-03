// Pattern adapted from AgentSDR (MIT, Kandid) — reimplemented, no code copied. Source: replyBridge.ts.
import { authoredBody, automatedReplyText } from "./booking-agent-replies";

type Signal = "human" | "out_of_office" | "auto_reply" | "bounce_hard" | "bounce_soft";
type Message = { fromEmail: string; subject: string; body: string; headers?: Readonly<Record<string, string>> | undefined };

export function detectAutomated({ fromEmail, subject, body, headers = {} }: Message): { kind: Signal; reason: string } {
  const localPart = fromEmail.trim().toLowerCase().split("@")[0] ?? "";
  const deliverySender = /^(mailer-daemon|postmaster)(?:[+._-]|$)/.test(localPart);
  const deliverySubject = /^(?:delivery status notification|undeliverable|(?:mail )?delivery (?:failed|failure)|address not found|user unknown|mailbox full)\b/i
    .test(subject.trim());
  const deliveryHeader = Boolean(headers["x-failed-recipients"]) ||
    /^multipart\/report\s*;.*\breport-type\s*=\s*"?delivery-status\b/i.test(headers["content-type"] ?? "");
  if (deliverySender || deliverySubject || deliveryHeader) {
    const diagnostic = subject + "\n" + authoredBody(body);
    if (/\b(?:4\.\d{1,3}\.\d{1,3}|4[0-9]{2}(?=[ -])|mailbox full|temporar(?:y|ily)|delivery (?:incomplete|delayed))\b/i.test(diagnostic)) {
      return { kind: "bounce_soft", reason: "temporary_delivery_failure" };
    }
    if ((deliverySender || deliverySubject) &&
      /\b(?:5\.\d{1,3}\.\d{1,3}|5[0-9]{2}(?=[ -])|user unknown|address not found|no such (?:user|mailbox)|recipient (?:does not exist|unknown))\b/i.test(diagnostic)) {
      return { kind: "bounce_hard", reason: "permanent_delivery_failure" };
    }
    return { kind: "bounce_soft", reason: "unconfirmed_delivery_failure" };
  }

  const textSignal = automatedReplyText(subject, body);
  if (textSignal) return { kind: textSignal, reason: "automatic_message_text" };
  const submitted = headers["auto-submitted"]?.split(";")[0]?.trim().toLowerCase();
  if (submitted && submitted !== "no") return { kind: "auto_reply", reason: "auto_submitted" };
  if (/^(bulk|junk|auto_reply)$/i.test(headers.precedence?.trim() ?? "")) return { kind: "auto_reply", reason: "precedence" };
  if ("x-autoreply" in headers || "x-autorespond" in headers) return { kind: "auto_reply", reason: "autoresponder_header" };
  if (/^(no-reply|noreply|donotreply)(?:[+._-]|$)/.test(localPart)) return { kind: "auto_reply", reason: "automated_sender" };
  return { kind: "human", reason: "no_automatic_signal" };
}
