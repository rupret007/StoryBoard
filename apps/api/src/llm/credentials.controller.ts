import {
  BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, HttpException,
  NotFoundException, Post, Req, ServiceUnavailableException, UseGuards
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { assertNotDevLogin } from "../auth/dev-login-guard";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SecretBox } from "../integrations/crypto/secret-box";
import { PrismaService } from "../prisma/prisma.service";
import { catalog, keySchema, probe, providerSchema, supported, type Provider } from "./provider-probe";

const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("save"), provider: providerSchema, model: z.string(), apiKey: keySchema }),
  z.strictObject({ action: z.literal("test"), provider: providerSchema }),
  z.strictObject({ action: z.literal("remove"), provider: providerSchema })
]);
const status = z.enum(["connected", "denied", "unsupported", "unavailable"]);

@Controller("llm-credentials")
@UseGuards(SessionAuthGuard)
export class CredentialsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly audit: AuditService,
    private readonly box: SecretBox
  ) {}

  private async view(artistId: string, preview = false) {
    const credentials = await this.prisma.client.bandLlmCredential.findMany({
      where: { artistId },
      select: { provider: true, model: true, suffix: true, checkedAt: true, checkStatus: true }
    });
    return {
      preview, available: this.box.configured(), catalog,
      credentials: credentials.map(row => {
        const provider = providerSchema.safeParse(row.provider);
        return {
          provider: provider.data ?? "unsupported",
          model: provider.success && supported(provider.data, row.model) ? row.model : "unsupported",
          masked: "••••" + row.suffix.slice(-4),
          checkedAt: row.checkedAt,
          checkStatus: row.checkStatus === null ? null : status.catch("unavailable").parse(row.checkStatus)
        };
      })
    };
  }

  @Get()
  @Header("Cache-Control", "private, no-store")
  async get(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(actor.id, req.storyboardSession ?? null, header);
    return this.view(artistId, actor.devBypass === true);
  }

  @Post()
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async change(@CurrentOperator() actor: RequestOperator, @Req() req: FastifyRequest,
    @Headers("x-artist-id") header: string | undefined, @Body() body: unknown) {
    const artistId = await this.membership.resolveArtistId(actor.id, req.storyboardSession ?? null, header);
    assertNotDevLogin(actor);
    await this.roles.assertOwner(actor.id, artistId);
    const parsed = command.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid provider settings");
    const input = parsed.data;
    const { action, provider } = input;
    const scope = { artistId, provider };
    const where = { artistId_provider: scope };
    const event = { artistId, actorOperatorId: actor.id, aggregateType: "llm_credential",
      aggregateId: artistId, action: `llm_credential.${action}`, metadata: { provider } };
    try {
      if (input.action === "test") {
        await this.testKey(artistId, provider, event);
      } else {
        await this.prisma.client.$transaction(async tx => {
          if (input.action === "remove") {
            await tx.bandLlmCredential.deleteMany({ where: scope });
          } else {
            if (!supported(provider, input.model)) throw new BadRequestException("Unsupported model");
            if (!this.box.configured()) throw new ServiceUnavailableException();
            const data = {
              encryptedPayload: this.box.encryptJson({ ...scope, apiKey: input.apiKey }),
              suffix: input.apiKey.slice(-4), model: input.model, checkedAt: null, checkStatus: null
            };
            await tx.bandLlmCredential.upsert({ where, create: { ...scope, ...data }, update: data });
          }
          await this.audit.log(event, tx);
        });
      }
      return await this.view(artistId);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException("Provider settings unavailable");
    }
  }

  private async testKey(artistId: string, provider: Provider, event: Parameters<AuditService["log"]>[0]) {
    const db = this.prisma.client;
    const where = { artistId_provider: { artistId, provider } };
    const saved = await db.bandLlmCredential.findUnique({ where, select: { id: true, updatedAt: true } });
    if (!saved) throw new NotFoundException();
    // Atomic across replicas, including rapid remove/re-save attempts.
    const claimed = await db.$executeRaw`
      INSERT INTO "BandLlmCooldown" ("artistId", provider, until)
      VALUES (${artistId}, ${provider}, CURRENT_TIMESTAMP + interval '1 minute')
      ON CONFLICT ("artistId", provider) DO UPDATE SET until = EXCLUDED.until
      WHERE "BandLlmCooldown".until <= CURRENT_TIMESTAMP`;
    if (!claimed) throw new HttpException("Wait a minute before testing again", 429);
    // A concurrent Remove or Replace must not cause a stale key to be sent.
    const row = await db.bandLlmCredential.findUnique({ where: { ...where, ...saved } });
    if (!row) throw new NotFoundException();
    let outcome = "unavailable";
    if (!supported(provider, row.model)) outcome = "unsupported";
    else if (this.box.configured()) {
      try {
        const secret = this.box.decryptJson<{ artistId: string; provider: string; apiKey: string }>(row.encryptedPayload);
        if (secret.artistId === artistId && secret.provider === provider && keySchema.safeParse(secret.apiKey).success) {
          outcome = await probe(provider, row.model, secret.apiKey);
        }
      } catch {
        // Corrupt or unreadable ciphertext produces the same safe receipt as an unavailable check.
      }
    }
    await db.$transaction(async tx => {
      const result = await tx.bandLlmCredential.updateMany({
        where: { artistId, provider, id: row.id, encryptedPayload: row.encryptedPayload },
        data: { checkedAt: new Date(), checkStatus: outcome }
      });
      if (!result.count) throw new NotFoundException();
      await tx.bandLlmReceipt.create({ data: { artistId, provider, model: supported(provider, row.model) ? row.model : "unsupported", operation: "test", outcome } });
      await this.audit.log({ ...event, metadata: { provider, outcome } }, tx);
    });
  }
}
