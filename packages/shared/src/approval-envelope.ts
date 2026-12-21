import { z } from "zod";
export const APPROVAL_SURFACES = ["web_chat", "web_approvals", "web_quick", "telegram", "routine", "automation"] as const;
export type ApprovalSurface = (typeof APPROVAL_SURFACES)[number];
export const approvalDecisionSchema = z.object({
  decision: z.enum(["approve", "approve_and_send", "reject"]),
  idempotencyKey: z.string().min(16).max(100).regex(/^[A-Za-z0-9:_-]+$/),
  expectedRevision: z.number().int().min(1),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  surface: z.enum(APPROVAL_SURFACES),
  reason: z.string().trim().max(300).optional(),
  overrides: z.array(z.object({ code: z.string().max(60), reason: z.string().trim().min(10).max(300) })).max(5).optional()
}).strict();
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionSchema>;

export const approvalContentEditSchema = z.object({
  idempotencyKey: z.string().min(16).max(100),
  expectedRevision: z.number().int().min(1),
  subject: z.string().trim().max(200).optional(),
  body: z.string().max(10_000),
}).strict();

export type ApprovalContentEditInput = z.infer<typeof approvalContentEditSchema>;
export type ApprovalDecisionKind = ApprovalDecisionInput["decision"] | "edit" | "execute";
export type ApprovalDecisionOutcome = "applied" | "duplicate" | "stale_revision" | "content_mismatch" | "guardrail_blocked" | "not_pending" | "forbidden" | "execution_unknown" | "revision_required" | "idempotency_conflict";
export type ApprovalExecutionState = "none" | "pending" | "attempted" | "confirmed" | "unknown" | "failed";
export type ApprovalDecisionResult = { outcome: ApprovalDecisionOutcome; message: string; storedOutcome?: ApprovalDecisionOutcome };
export type ApprovalAttachment = Readonly<{
  id: string;
  version: number;
  sha256: string;
  byteSize: number;
  mediaType: string;
}>;

export type ApprovalEnvelope = Readonly<{
  approvalId: string;
  actionType: string;
  providerAccountId: string;
  recipients: Readonly<{ to: readonly string[]; cc: readonly string[]; bcc: readonly string[]; replyTo: string | null }>;
  threadId: string | null;
  subject: string | null;
  body: string;
  linkUrls: readonly string[];
  attachments: readonly ApprovalAttachment[];
  /** Canonical structured data for batches and action-specific fields. */
  actionData?: string;
}>;

export function approvalContentCanonical(input: ApprovalEnvelope): string {
  const { to, cc, bcc, replyTo } = input.recipients;
  return JSON.stringify([input.approvalId, input.actionType, input.providerAccountId,
    [to, cc, bcc, replyTo], input.threadId, input.subject, input.body, input.linkUrls,
    input.attachments.map(({ id, version, sha256, byteSize, mediaType }) =>
      [id, version, sha256, byteSize, mediaType]), ...(input.actionData === undefined ? [] : [input.actionData])]);
}

const display = new Set(["threadAgeDays", "thumbUrl", "expiresIn", "receivedAtLabel", "guardrailBadge", "dryRunPreview", "executionResult", "executionError", "executionFailedAt", "rejectionReason", "staleReason"]);

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !display.has(key))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, v]) => [key, stable(v)]));
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter(x => typeof x === "string") : typeof v === "string" ? [v] : [];

// Preserve message boundaries, campaign mappings, calendar times and social
// destinations even when an action has more fields than a single email.
export function approvalEnvelope(row: { id: string; actionType: string; payload: unknown }): ApprovalEnvelope {
  const p = record(row.payload);
  const messages = Array.isArray(p.holds) ? p.holds.map(record) : Array.isArray(p.drafts) ? p.drafts.map(d => record(record(d).message))
    : Array.isArray(p.targets) ? p.targets.map(record) : [p];
  const first = messages[0] ?? {};
  return {
    approvalId: row.id, actionType: row.actionType,
    providerAccountId: String(p.providerAccountId ?? first.providerAccountId ?? first.accountExternalId ?? p.mailboxId ?? ""),
    recipients: {
      to: messages.flatMap(m => strings(m.to ?? record(m.recipients).to)), cc: messages.flatMap(m => strings(m.cc ?? record(m.recipients).cc)),
      bcc: messages.flatMap(m => strings(m.bcc ?? record(m.recipients).bcc)), replyTo: strings(first.replyTo ?? record(first.recipients).replyTo)[0] ?? null
    },
    threadId: strings(first.threadId)[0] ?? null, subject: strings(first.subject ?? first.title)[0] ?? null,
    body: messages.map(m => String(m.body ?? m.caption ?? m.description ?? "")).join("\n"),
    actionData: JSON.stringify(stable(row.payload)) ?? "",
    linkUrls: messages.flatMap(m => strings(m.linkUrls)),
    attachments: messages.flatMap(m => Array.isArray(m.attachments) ? m.attachments.map(a => {
      const file = record(a);
      return { id: String(file.id), version: Number(file.version), sha256: String(file.sha256),
        byteSize: Number(file.byteSize), mediaType: String(file.mediaType) };
    }) : [])
  };
}

