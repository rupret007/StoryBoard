import { ConflictException } from "@nestjs/common";
import type { ApprovalCard } from "@storyboard/shared";
import type { ApprovalRequest, OutreachGuardrailReport } from "../generated/prisma/client";

// The persisted guardrail hash covers the payload, while PR 22 binds the full envelope.
export function surfaceReport(row: ApprovalRequest, saved: OutreachGuardrailReport): ApprovalCard["report"] {
  if (!saved.id || saved.artistId !== row.artistId || saved.approvalId !== row.id || saved.revision !== row.revision ||
      !Array.isArray(saved.findings) || !["pass", "warn", "block"].includes(saved.verdict))
    throw new ConflictException("Email checks changed. Refresh before reviewing.");
  return { verdict: saved.verdict, findings: saved.findings } as ApprovalCard["report"];
}
