import { activityIngestSchema } from "@storyboard/shared";
import { BadRequestException, Body, Post, Controller, Get, Headers, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditService } from "../audit/audit.service";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { PrismaService } from "../prisma/prisma.service";
import { projectAuditEventForRead, projectAuditEventsForRead } from "./audit-event-projection";
import { AUDIT_EXPORT_LIMIT, auditExportCsv, auditExportFilters, projectAuditEventForExport } from "./audit-export";

@Controller("audit-events")
@UseGuards(SessionAuthGuard)
export class AuditEventsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly audit: AuditService
  ) {}

  @Post("ingest")
  async ingest(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = activityIngestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { action, ...metadata } = parsed.data;
    const { externalRef } = metadata;
    return this.prisma.client.$transaction(async tx => {
      if (externalRef) {
        // Serialize concurrent retries without changing the immutable audit table.
        const key = JSON.stringify(["activity", artistId, externalRef]);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        const existing = await tx.auditEvent.findFirst({
          where: { artistId, metadata: { path: ["externalRef"], equals: externalRef } }
        });
        if (existing) return projectAuditEventForRead(existing);
      }
      return this.audit.log({
        artistId, aggregateType: "Activity", aggregateId: externalRef ?? artistId,
        actorOperatorId: operator.id, actorLabel: operator.email, action, metadata
      }, tx);
    });
  }

  @Get()
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("take") take?: string
  ) {
    const artistId = await this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      artistHeader
    );
    const n = take ? Math.min(parseInt(take, 10) || 50, 200) : 50;
    const events = await this.prisma.client.auditEvent.findMany({
      where: { artistId },
      orderBy: { createdAt: "desc" },
      take: n
    });
    return projectAuditEventsForRead(events);
  }

  @Get("export")
  async exportEvents(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: { format?: string; from?: string; to?: string },
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    const { format, from, to } = auditExportFilters(query);
    const createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    const rows = await this.prisma.client.auditEvent.findMany({
      where: { artistId, ...(from || to ? { createdAt } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: AUDIT_EXPORT_LIMIT + 1
    });
    const truncated = rows.length > AUDIT_EXPORT_LIMIT;
    const events = rows.slice(0, AUDIT_EXPORT_LIMIT).map(projectAuditEventForExport);
    const result = format === "json" ? { events, truncated } : auditExportCsv(events);

    await this.audit.log({
      artistId,
      aggregateType: "AuditEvent",
      aggregateId: artistId,
      action: "audit_exported",
      actorOperatorId: operator.id,
      metadata: { count: events.length, truncated, format, from: from?.toISOString() ?? null, to: to?.toISOString() ?? null }
    });

    reply.headers({
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="audit-log.${format}"`,
      "access-control-expose-headers": "x-audit-truncated",
      "x-audit-truncated": String(truncated)
    });
    reply.type(format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8");
    return result;
  }
}
