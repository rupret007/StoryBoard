import type { FastifyInstance } from "fastify";
import { RedisFixedWindowRateLimiter } from "../common/fixed-window-rate-limiter";
import { GROKBOT_CALLBACK_PATH } from "../grokbot/grokbot-signature";
import { STRIPE_WEBHOOK_PATH } from "../integrations/stripe-webhook-raw-body";

const frequentReads = new Set(["/auth/me", "/integrations/status"]);
const providerWebhooks = new Set([
  STRIPE_WEBHOOK_PATH,
  "/integrations/telegram/webhook",
  GROKBOT_CALLBACK_PATH
]);

export function attachAuthIntegrationRateLimit(
  fastify: FastifyInstance,
  options: { devLoginEnabled?: boolean; now?: () => number } = {}
): void {
  const windowOptions = { windowMs: 60_000, maxKeys: 10_000, ...(options.now ? { now: options.now } : {}) };
  const standard = new RedisFixedWindowRateLimiter("auth", { ...windowOptions, limit: 30 });
  const highVolume = new RedisFixedWindowRateLimiter("auth-reads", { ...windowOptions, limit: 300 });
  fastify.addHook("onClose", async () => {
    standard.onModuleDestroy();
    highVolume.onModuleDestroy();
  });

  fastify.addHook("onRequest", async (request, reply) => {
    const route = request.routeOptions.url;
    if (!route || request.method === "OPTIONS" || providerWebhooks.has(route)) return;
    const isAuthRoute = route === "/auth" || route.startsWith("/auth/");
    const isIntegrationRoute = route === "/integrations" || route.startsWith("/integrations/");
    if (!isAuthRoute && !isIntegrationRoute) return;

    // Use the matched route and socket peer so query strings and forwarding headers cannot vary the bucket.
    const address = request.raw.socket.remoteAddress;
    const key = address ? `${route} ${address}` : undefined;
    const isEnabledDevLogin = options.devLoginEnabled && route === "/auth/dev/login";
    const limiter = frequentReads.has(route) || isEnabledDevLogin ? highVolume : standard;
    if (await limiter.allow(key)) return;

    return reply
      .header("Retry-After", String(await limiter.retryAfterSeconds(key)))
      .header("Cache-Control", "no-store")
      .header("Access-Control-Expose-Headers", "Retry-After")
      .code(429)
      .send({ statusCode: 429, message: "Too many requests. Wait a moment and try again." });
  });
}
