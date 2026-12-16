import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import {
  networkConnectionCreateSchema,
  networkConnectionPatchSchema,
  networkLedgerCreateSchema,
  networkLedgerSettleSchema,
  networkListQuerySchema,
  networkMarkSentSchema,
  networkPrepareSchema,
  networkTouchCreateSchema
} from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { NetworkingService } from "./networking.service";

/** Bands, promoters, venue people and scene connectors. Any role reads; members draft. Nothing sends. */
@Controller("networking")
@UseGuards(SessionAuthGuard)
export class NetworkingController {
  constructor(
    private readonly networking: NetworkingService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, header?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header);
  }

  private actor(operator: RequestOperator) {
    return { actorLabel: operator.email, actorOperatorId: operator.id };
  }

  @Get("connections")
  async list(
    @Query() query: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    const parsed = networkListQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.networking.list(artistId, parsed.data, new Date(), operator.id);
  }

  @Get("connections/:id")
  async get(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    return this.networking.get(await this.artistId(operator.id, req, header), id, new Date(), operator.id);
  }

  @Post("connections")
  async create(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = networkConnectionCreateSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.networking.create(artistId, parsed.data, this.actor(operator));
  }

  @Patch("connections/:id")
  async update(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = networkConnectionPatchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.networking.update(artistId, id, parsed.data, this.actor(operator));
  }

  @Post("connections/:id/touches")
  async logTouch(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = networkTouchCreateSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.networking.logTouch(artistId, id, parsed.data, this.actor(operator));
  }

  @Post("connections/:id/ledger")
  async openLedger(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = networkLedgerCreateSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.networking.openLedger(artistId, id, parsed.data, this.actor(operator));
  }

  @Patch("ledger/:entryId")
  async settleLedger(
    @Param("entryId") entryId: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = networkLedgerSettleSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.networking.settleLedger(artistId, entryId, parsed.data.settledOn, this.actor(operator));
  }

  @Get("touches/:touchId/sent-review")
  @Header("Cache-Control", "private, no-store")
  async sentReview(
    @Param("touchId") touchId: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.networking.sentReview(artistId, touchId);
  }

  @Post("touches/:touchId/mark-sent")
  @HttpCode(200)
  async markSent(
    @Param("touchId") touchId: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = networkMarkSentSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.networking.markSent(artistId, touchId, parsed.data, this.actor(operator));
  }

  @Post("connections/:id/prepare")
  async prepare(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = networkPrepareSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.networking.prepare(artistId, id, parsed.data, this.actor(operator));
  }

  @Post("suggestions/refresh")
  async refresh(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.networking.refreshSuggestions(artistId, this.actor(operator));
  }
}
