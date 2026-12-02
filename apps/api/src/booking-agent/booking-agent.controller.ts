import { BadRequestException, Body, Controller, Delete, Get, Headers, Param, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { bookingAgentSettingsPatch, bookingOptOutSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { BookingAgentScheduler } from "./booking-agent.scheduler";
import { BookingAgentService } from "./booking-agent.service";

const killSwitchBody = z.strictObject({ engaged: z.boolean() });
const tickBody = z.strictObject({ dryRun: z.boolean().optional() });
const pageQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25)
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new BadRequestException(
    parsed.error.issues.map(({ path, message }) => path.length ? `${path.join(".")}: ${message}` : message)
  );
  return parsed.data;
}

@Controller("booking-agent")
@UseGuards(SessionAuthGuard)
export class BookingAgentController {
  constructor(
    private readonly agent: BookingAgentService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly scheduler: BookingAgentScheduler
  ) {}

  private artistId(operator: RequestOperator, req: FastifyRequest, header?: string) {
    return this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
  }

  @Post("run")
  async run(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    return this.agent.run(artistId, {}, actor);
  }

  @Post("discover")
  async discover(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    return this.agent.discover(artistId, {}, actor);
  }

  @Post("tick")
  async tick(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header: string | undefined, @Body() body: unknown) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    return this.agent.tick(artistId, parse(tickBody, body === undefined ? {} : body), actor);
  }

  @Get("actions")
  async actions(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header: string | undefined, @Query() query: unknown) {
    const { page, limit } = parse(pageQuery, query);
    return this.agent.actions(await this.artistId(actor, req, header), page, limit);
  }

  @Post("replies/ingest")
  async ingestReplies(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    return this.agent.ingestReplies(artistId, {}, actor);
  }

  @Get("replies")
  async replies(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header: string | undefined, @Query() query: unknown) {
    const { page, limit } = parse(pageQuery, query);
    return this.agent.replies(await this.artistId(actor, req, header), page, limit);
  }

  @Post("negotiate")
  async negotiate(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    return this.agent.negotiate(artistId, {}, actor);
  }

  @Get("holds")
  async holds(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.agent.holds(await this.artistId(actor, req, header));
  }

  @Get("settings")
  async settings(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.agent.settings(await this.artistId(actor, req, header));
  }

  @Put("settings")
  async put(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header: string | undefined, @Body() body: unknown) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    const result = await this.agent.changeSettings(artistId, actor, parse(bookingAgentSettingsPatch, body));
    await this.scheduler.sync(artistId);
    return result;
  }

  @Post("kill-switch")
  async killSwitch(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header: string | undefined, @Body() body: unknown) {
    const artistId = await this.artistId(actor, req, header);
    const { engaged } = parse(killSwitchBody, body);
    await this.roles.assertMinRole(actor.id, artistId, engaged ? "member" : "owner");
    const result = await this.agent.setKillSwitch(artistId, actor, engaged);
    await this.scheduler.sync(artistId);
    return result;
  }

  @Get("opt-outs")
  async optOuts(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.agent.optOuts(await this.artistId(actor, req, header));
  }

  @Post("opt-outs")
  async addOptOut(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header: string | undefined, @Body() body: unknown) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertCanMutateWorkflow(actor.id, artistId);
    return this.agent.addOptOut(artistId, actor, parse(bookingOptOutSchema, body));
  }

  @Delete("opt-outs/:id")
  async removeOptOut(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header: string | undefined, @Param("id") id: string) {
    const artistId = await this.artistId(actor, req, header);
    await this.roles.assertOwner(actor.id, artistId);
    return this.agent.removeOptOut(artistId, actor, id);
  }
}
