import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Req, UseGuards } from "@nestjs/common";
import { quietNudgePrepareSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { QuietVenuesService } from "./quiet-venues.service";

/** Venues that went quiet after we answered. Any role reads; members prepare a draft for approval. */
@Controller("quiet-venues")
@UseGuards(SessionAuthGuard)
export class QuietVenuesController {
  constructor(private readonly quiet: QuietVenuesService, private readonly membership: MembershipService, private readonly roles: RolePolicyService) {}

  private artistId(operatorId: string, req: FastifyRequest, header?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header);
  }

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.quiet.list(await this.artistId(operator.id, req, header));
  }

  @Post(":opportunityId/prepare")
  async prepare(
    @Param("opportunityId") opportunityId: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = quietNudgePrepareSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.quiet.prepare(artistId, opportunityId, parsed.data, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
