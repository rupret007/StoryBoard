import { BadRequestException, Controller, Headers, HttpCode, HttpStatus, PayloadTooLargeException, Post, Req, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { grokBotResultSchema, grokBotReviewResultSchema, isGrokBotReviewResult } from "@storyboard/shared";
import { GrokBotEscalationsService } from "./grokbot-escalations.service";
import { GROKBOT_MAX_RAW_BODY_BYTES, GROKBOT_SIGNATURE_HEADER, GROKBOT_TIMESTAMP_HEADER, verifyGrokBotSignature } from "./grokbot-signature";

export const grokBotAnswerSchema = z.object({
  escalationId: z.string().min(1).max(64),
  status: z.enum(["in_progress", "answered", "declined"]),
  note: z.string().max(20000).optional(),
  draftReply: z.object({ subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(20000) }).strict().optional(),
  result: z.union([grokBotReviewResultSchema, grokBotResultSchema]).optional()
}).strict().refine((value) => !value.result || !isGrokBotReviewResult(value.result)
  || (value.status === "answered" && value.note === undefined && value.draftReply === undefined),
{ message: "A structured result requires answered status and contains its own notes and draft." });

type RawBodyRequest = FastifyRequest & { rawBody?: string };

/** HMAC-authenticated (same secret as the outbound webhook); no session, no CSRF origin. */
@Controller("integrations/grokbot")
export class GrokBotCallbackController {
  constructor(private readonly config: ConfigService, private readonly escalations: GrokBotEscalationsService) {}

  @Post("callback")
  @HttpCode(HttpStatus.OK)
  async callback(@Req() req: FastifyRequest, @Headers(GROKBOT_SIGNATURE_HEADER) signature?: string, @Headers(GROKBOT_TIMESTAMP_HEADER) timestamp?: string) {
    const secret = this.config.get<string>("GROKBOT_WEBHOOK_SECRET")?.trim();
    if (!secret) throw new ServiceUnavailableException("Grok Bot webhook secret is not configured");
    const raw = (req as RawBodyRequest).rawBody ?? null;
    if (raw && Buffer.byteLength(raw, "utf8") > GROKBOT_MAX_RAW_BODY_BYTES) throw new PayloadTooLargeException("Grok Bot callback too large");
    const verified = verifyGrokBotSignature({ secret, rawBody: raw, signatureHeader: signature, timestampHeader: timestamp });
    if (!verified.ok) throw new UnauthorizedException(verified.reason === "timestamp_expired" ? "Signature timestamp expired" : "Invalid signature");
    let json: unknown;
    try { json = JSON.parse(raw!); } catch { throw new BadRequestException("Body must be JSON"); }
    const parsed = grokBotAnswerSchema.safeParse(json);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    if (parsed.data.status === "answered" && !parsed.data.note && !parsed.data.draftReply && !parsed.data.result) throw new BadRequestException("An answer needs a note, a result or a draftReply");
    return this.escalations.receiveAnswer(parsed.data);
  }
}
