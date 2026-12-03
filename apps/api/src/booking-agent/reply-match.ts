// Pattern adapted from cold-cli (MIT, Anders Myrmel) — reimplemented, no code copied. Source: reply.go.
type ReplyHeaders = {
  threadId?: string | undefined;
  inReplyTo?: string | undefined;
  references?: string | readonly string[] | undefined;
};
type TrackedAction = { providerThreadId?: string | null; rfcMessageId?: string | null };

const messageIds = (value: string) => value.toLowerCase().match(/[^\s<>]+@[^\s<>]+/g) ?? [];

export function matchReplyToAction<T extends TrackedAction>({ threadId, inReplyTo, references }: ReplyHeaders, actions: readonly T[]): T | null {
  const thread = threadId ? actions.filter((action) => action.providerThreadId === threadId) : [];
  if (thread.length) return thread.length === 1 ? thread[0]! : null;

  const ids = new Set(messageIds([inReplyTo, ...(typeof references === "string" ? [references] : references ?? [])].join(" ")));
  const matches = actions.filter(({ rfcMessageId }) => rfcMessageId && messageIds(rfcMessageId).some((id) => ids.has(id)));
  return matches.length === 1 ? matches[0]! : null;
}
