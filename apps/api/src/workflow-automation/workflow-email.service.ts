import { Injectable, Logger } from "@nestjs/common";
import { checkDeliverableEmail } from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import { AdapterRegistryResolver } from "../integrations/adapter-registry.resolver";
import { PrismaService } from "../prisma/prisma.service";
import type { NotifyOperator } from "./membership-notify-targets.service";

@Injectable()
export class WorkflowEmailService {
  private readonly log = new Logger(WorkflowEmailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryResolver,
    private readonly audit: AuditService
  ) {}

  async draftForOperatorIfEnabled(input: {
    artistId: string;
    recipient: NotifyOperator;
    subject: string;
    body: string;
    auditAction: string;
    auditMetadata: Record<string, unknown>;
  }): Promise<{ mode: string; draftId?: string; skipped?: string }> {
    const op = await this.prisma.client.operator.findUnique({
      where: { id: input.recipient.operatorId },
      select: { workflowEmailEnabled: true }
    });
    if (!op?.workflowEmailEnabled) {
      return { mode: "skipped", skipped: "operator_pref_disabled" };
    }
    // A local sign-in identity (for example the Dev login operator at
    // `@localhost`) is not a mailbox. Skip it instead of asking Gmail to
    // draft to an address it will reject with "Invalid To header".
    const deliverable = checkDeliverableEmail(input.recipient.email);
    if (!deliverable.ok) {
      await this.audit.log({
        artistId: input.artistId,
        aggregateType: "workflow_email",
        aggregateId: input.recipient.operatorId,
        action: `${input.auditAction}.skipped`,
        actorLabel: "automation",
        actorOperatorId: null,
        metadata: { ...input.auditMetadata, skipped: "undeliverable_recipient", reason: deliverable.reason }
      });
      return { mode: "skipped", skipped: "undeliverable_recipient" };
    }
    const adapters = await this.registry.resolveForArtist(input.artistId);
    try {
      const r = await adapters.gmail.draftMessage({
        to: input.recipient.email,
        subject: input.subject,
        body: input.body
      });
      await this.audit.log({
        artistId: input.artistId,
        aggregateType: "workflow_email",
        aggregateId: input.recipient.operatorId,
        action: input.auditAction,
        actorLabel: "automation",
        actorOperatorId: null,
        metadata: {
          ...input.auditMetadata,
          gmailMode: adapters.gmail.mode,
          draftId: r.draftId
        }
      });
      return { mode: adapters.gmail.mode, draftId: r.draftId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn(`workflow email draft failed: ${message}`);
      await this.audit.log({
        artistId: input.artistId,
        aggregateType: "workflow_email",
        aggregateId: input.recipient.operatorId,
        action: `${input.auditAction}.failed`,
        actorLabel: "automation",
        actorOperatorId: null,
        metadata: { ...input.auditMetadata, error: message.slice(0, 500) }
      });
      throw err;
    }
  }
}
