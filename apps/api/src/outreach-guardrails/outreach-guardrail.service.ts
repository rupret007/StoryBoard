import { createHash } from "node:crypto";
import { BadRequestException, Injectable } from "@nestjs/common";
import { evaluateOutreachGuardrails, guardrailUnavailable, OUTREACH_GUARDRAILS_POLICY_VERSION as policyVersion } from "@storyboard/shared";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";
import { loadGuardrailContext } from "./guardrail-context.loader";

function hash(value: unknown) {
  const canonical = JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
  return createHash("sha256").update(canonical).digest("hex");
}

function refused(findings: unknown) {
  return new BadRequestException({ code: "guardrail_blocked", message: "Check this email before continuing. Nothing was sent.", findings });
}

export function guarded(action: string) {
  return action === "outbound_email_batch" || action === "outbound_email_send_batch";
}

@Injectable()
export class OutreachGuardrailService {
  async evaluate(db: Prisma.TransactionClient, row: ApprovalRequest) {
    try {
      const contentHash = hash(row.payload);
      let snapshot;
      try {
        const inputs = await loadGuardrailContext(db, row, contentHash);
        const findings = inputs.flatMap(({ draft, context }) => evaluateOutreachGuardrails(draft, context).findings);
        snapshot = { findings, context: hash(inputs.map(input => input.context)) };
      } catch {
        snapshot = { findings: [guardrailUnavailable()], context: "unavailable" };
      }
      const { findings } = snapshot;
      const evidenceVersions = { schema: 1, contentHash, context: snapshot.context };
      const key = { artistId: row.artistId, approvalId: row.id, revision: row.revision, policyVersion, contentHash, evidenceHash: hash(evidenceVersions) };
      const verdict = findings.some(f => f.severity === "block") ? "block" : findings.length ? "warn" : "pass";
      await db.outreachGuardrailReport.createMany({ data: [{ ...key, evidenceVersions, findings, verdict }], skipDuplicates: true });
      const saved = await db.outreachGuardrailReport.findFirstOrThrow({ where: key });
      if (!saved || saved.verdict !== verdict || hash(saved.findings) !== hash(findings)) throw refused([guardrailUnavailable()]);
      return saved;
    } catch {
      throw refused([guardrailUnavailable()]);
    }
  }

  async enforce(db: Prisma.TransactionClient, row: ApprovalRequest) {
    const saved = await this.evaluate(db, row);
    if (saved.verdict === "block") throw refused(saved.findings);
  }
}
