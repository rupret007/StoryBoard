import { BadRequestException, Body, Controller, Get, Headers, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { bandRulesPatchSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { BandRulesService } from "./band-rules.service";

const approveSchema = z.object({ updatedAt: z.iso.datetime() }).strict();
const optionalInt = z.coerce.number().int().min(0).max(2_147_483_647).optional();
const checkQuerySchema = z.object({
  feeMinor: optionalInt,
  currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
  date: z.iso.date().optional(),
  driveMinutes: optionalInt,
  setLengthMinutes: optionalInt
}).strict();

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/** Band booking rules. Members propose changes; an owner approves them. Nothing here sends. */
@Controller("band-rules")
@UseGuards(SessionAuthGuard)
export class BandRulesController {
  constructor(
    private readonly rules: BandRulesService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  @Get()
  async get(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    return this.rules.get(await this.artistId(operator.id, req, artistHeader));
  }

  @Get("check")
  async check(@Query() query: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const offer = parse(checkQuerySchema, query);
    return this.rules.check(artistId, {
      feeMinor: offer.feeMinor ?? null, currency: offer.currency ?? null, date: offer.date ?? null,
      driveMinutes: offer.driveMinutes ?? null, setLengthMinutes: offer.setLengthMinutes ?? null
    });
  }

  @Patch()
  async update(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.rules.update(artistId, parse(bandRulesPatchSchema, body), { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Post("approve")
  async approve(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    const { updatedAt } = parse(approveSchema, body);
    return this.rules.approve(artistId, updatedAt, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
