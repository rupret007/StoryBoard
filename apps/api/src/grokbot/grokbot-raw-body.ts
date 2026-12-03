import type { FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { bufferStripeWebhookRawBody, isStripeWebhookPayloadTooLargeError } from "../integrations/stripe-webhook-raw-body";
import { GROKBOT_CALLBACK_PATH, GROKBOT_MAX_RAW_BODY_BYTES } from "./grokbot-signature";

/** Keep the exact posted bytes for HMAC verification on the Grok Bot callback only. */
export function attachGrokBotRawBody(fastify: FastifyInstance): void {
  fastify.addHook("preParsing", async (request, reply, payload) => {
    const path = String(request.url ?? "").split("?")[0] ?? "";
    if (path !== GROKBOT_CALLBACK_PATH) return payload;
    const declared = Number(request.headers["content-length"]);
    try {
      const buffer = await bufferStripeWebhookRawBody(payload, { maxBytes: GROKBOT_MAX_RAW_BODY_BYTES, ...(Number.isFinite(declared) ? { declaredLength: declared } : {}) });
      (request as typeof request & { rawBody?: string }).rawBody = buffer.toString("utf8");
      return Readable.from(buffer);
    } catch (error) {
      if (isStripeWebhookPayloadTooLargeError(error)) reply.header("connection", "close");
      throw error;
    }
  });
}
