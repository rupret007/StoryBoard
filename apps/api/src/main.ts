import "reflect-metadata";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { NestFastifyApplication } from "@nestjs/platform-fastify";
import { AppModule } from "./app.module";
import { attachAuthIntegrationRateLimit } from "./auth/auth-integration-rate-limit";
import { armShutdownDeadline } from "./common/shutdown";
import { installRequestAuthContext } from "./auth/dev-login-guard";
import "./auth/request-operator";
import { calendarFeedHttpOptions } from "./calendar-feed/calendar-feed-http";
import { apiLogger } from "./config/api-logger";
import { attachStripeWebhookRawBody } from "./integrations/stripe-webhook-raw-body";
import { attachGrokBotRawBody } from "./grokbot/grokbot-raw-body";
import { ReportExceptionsFilter } from "./observability/report-exceptions.filter";
import { startApiObservability } from "./observability/sentry";
import { SocialMediaUploadAdapter } from "./social/social-media-upload-adapter";

async function bootstrap() {
  const logger = apiLogger();
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new SocialMediaUploadAdapter(calendarFeedHttpOptions),
    logger ? { logger } : undefined
  );

  // Lets providers flush on SIGTERM, such as queued analytics events.
  app.enableShutdownHooks();
  armShutdownDeadline(() => {
    new Logger("Shutdown").warn("Shutdown deadline reached; exiting");
    process.exit(0);
  });

  const config = app.get(ConfigService);
  if (startApiObservability({
    SENTRY_DSN: config.get<string>("SENTRY_DSN"),
    SENTRY_ENVIRONMENT: config.get<string>("SENTRY_ENVIRONMENT"),
    SENTRY_RELEASE: config.get<string>("SENTRY_RELEASE"),
    NODE_ENV: config.get<string>("NODE_ENV")
  })) {
    app.useGlobalFilters(new ReportExceptionsFilter(app.getHttpAdapter()));
  }
  const webUrl = config.getOrThrow<string>("WEB_URL");
  const corsOrigins = Array.from(new Set([webUrl, "http://localhost:3000"]));

  await app.register(cors, {
    origin: corsOrigins,
    credentials: true,
    // The web app is intentionally a separate origin in local development and
    // production deployments. Its API workflows use PATCH and PUT as well as
    // the browser defaults, so the preflight policy must match the API surface.
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
  });

  await app.register(cookie, {
    secret: config.getOrThrow<string>("SESSION_SECRET")
  });

  const fastify = app.getHttpAdapter().getInstance();
  attachAuthIntegrationRateLimit(fastify, {
    devLoginEnabled: config.get<string>("NODE_ENV") === "development" &&
      config.get<boolean>("AUTH_DEV_BYPASS") === true
  });
  installRequestAuthContext(fastify);
  attachStripeWebhookRawBody(fastify);
  attachGrokBotRawBody(fastify);

  const port = config.getOrThrow<number>("API_PORT");
  const listenHost = config.get<string>("API_LISTEN_HOST") ?? "0.0.0.0";
  await app.listen(port, listenHost);
}

bootstrap();
