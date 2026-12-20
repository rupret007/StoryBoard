import { Body, Controller, Get, Header, Headers, HttpCode, Patch, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AutomationService } from "./automation.service";

/**
 * Controlled Automation for the open band (`x-artist-id`, else the session band).
 * Members and viewers may read. Only owners change the dial, caps, or Pause all.
 */
@Controller("automation")
@UseGuards(SessionAuthGuard)
export class AutomationController {
  constructor(
    private readonly automation: AutomationService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operator: RequestOperator, req: FastifyRequest, header?: string) {
    return this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
  }

  @Get()
  @Header("Cache-Control", "private, no-store")
  async get(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(actor, req, header);
    const role = await this.roles.getRole(actor.id, artistId);
    return this.automation.view(artistId, role === "owner");
  }

  @Patch()
  async patch(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest,
    @Headers("x-artist-id") header: string | undefined, @Body() body: unknown) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    await this.automation.update(artistId, actor, body);
    return this.automation.view(artistId, true);
  }

  @Post("pause")
  @HttpCode(200)
  async pause(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    await this.automation.setPaused(artistId, actor, true);
    return this.automation.view(artistId, true);
  }

  @Post("resume")
  @HttpCode(200)
  async resume(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    await this.automation.setPaused(artistId, actor, false);
    return this.automation.view(artistId, true);
  }
}
