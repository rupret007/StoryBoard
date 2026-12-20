import { BadRequestException, Controller, Get, Header, Headers, Query, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "./auth/current-operator.decorator";
import { MembershipService } from "./auth/membership.service";
import type { RequestOperator } from "./auth/request-operator";
import { RolePolicyService } from "./auth/role-policy.service";
import { SessionAuthGuard } from "./auth/session-auth.guard";
import { csvCell } from "./common/csv";
import { requireFeature } from "./plan/entitlements";
import { PrismaService } from "./prisma/prisma.service";

const exportQuery = z.strictObject({
  artistId: z.string().trim().min(1).optional(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional()
});

@Controller("usage")
@UseGuards(SessionAuthGuard)
export class UsageController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  @Get("export.csv")
  @Header("content-type", "text/csv; charset=utf-8")
  @Header("content-disposition", 'attachment; filename="usage.csv"')
  @Header("cache-control", "no-store")
  async export(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string) {
    const parsed = exportQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException("Choose a month in YYYY-MM format.");
    const artistId = await this.membership.resolveArtistId(op.id, req.storyboardSession ?? null, header, parsed.data.artistId);
    await this.roles.assertOwner(op.id, artistId);
    await requireFeature(this.prisma.client, artistId, "usage_csv_export");
    const month = parsed.data.month ?? new Date().toISOString().slice(0, 7);
    const start = new Date(`${month}-01T00:00:00.000Z`);
    const end = new Date(start);
    end.setUTCMonth(end.getUTCMonth() + 1);
    const events = await this.prisma.client.usageEvent.findMany({
      where: { artistId, occurredAt: { gte: start, lt: end } },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      select: { occurredAt: true, kind: true, feature: true, quantity: true }
    });
    const rows = events.map((event) =>
      [artistId, event.occurredAt.toISOString(), event.kind, event.feature, String(event.quantity)].map(csvCell).join(",")
    );
    return ["artistId,occurredAt,kind,feature,quantity", ...rows, ""].join("\r\n");
  }
}
