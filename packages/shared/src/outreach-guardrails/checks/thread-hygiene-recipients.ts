import { detectAutomated } from "../../reply-signals";
import { finding } from "../copy";
import { isPlaceholderRecipient, type Check } from "../types";

export const replyRecipients: Check = ({ to, cc, bcc, replyTo, body, threadId, intent }, { reply }) => {
  const issues = [];
  if (to.some(isPlaceholderRecipient))
    issues.push(finding("placeholder_recipient", "This draft uses a placeholder address", "Reject this draft and add a valid venue email in Contacts."));
  const sender = reply?.from.trim().toLowerCase();
  if (to.length !== 1 || cc?.length || bcc?.length || (sender && to[0]?.trim().toLowerCase() !== sender) ||
      replyTo?.some(address => address.trim().toLowerCase() !== sender))
    issues.push(finding("recipient_expansion", "Reply to sender only", "Remove extra addresses so private details stay in this conversation."));
  if (reply?.replyToMismatch || (reply?.replyTo && reply.replyTo.trim().toLowerCase() !== sender))
    issues.push(finding("reply_to_mismatch", "Check the reply address", "The suggested reply address differs from the sender."));
  if (reply?.hadCc || reply?.cc?.length)
    issues.push(finding("cc_present_in_original", "Only the sender will get this", "The original email copied other people.", "warn"));
  if ((reply && threadId !== reply.threadId) || (!reply && intent?.askKind === "reply_in_thread"))
    issues.push(finding("thread_mismatch", "Check the conversation", "We couldn’t match this reply to its original thread."));
  if (sender && detectAutomated({ fromEmail: sender, subject: "", body: "" }).kind !== "human")
    issues.push(finding("reply_to_automated_sender", "Find a person to reply to", "This looks like an automatic mailbox."));
  if ((reply || threadId) && /forwarded message|original message|^\s*>.*@|^from:.*@|^on .*@.*wrote:/im.test(body))
    issues.push(finding("confidential_quoted_history", "Trim the quoted conversation", "Remove forwarded mail or private history before replying."));
  return issues;
};
