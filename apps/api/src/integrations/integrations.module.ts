import { Global, Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { AuthModule } from "../auth/auth.module";
import { AdapterRegistryResolver } from "./adapter-registry.resolver";
import { buildAdapterRegistry, integrationEnvSlice } from "./build-registry";
import { SecretBox } from "./crypto/secret-box";
import { IntegrationsGoogleLinkController } from "./google-oauth.controller";
import { OAuthPkceStore } from "./oauth-pkce-store";
import { PersonalGoogleController } from "./personal-google.controller";
import { IntegrationsStatusController } from "./integrations-status.controller";
import { StripeWebhookController } from "./stripe-webhook.controller";
import { StripeWebhookIdempotencyService } from "./stripe-webhook-idempotency.service";
import { StripeWebhookService } from "./stripe-webhook.service";

/** @deprecated Prefer thinking of this as the adapter registry; name kept for stable wiring */
export const MOCK_ADAPTERS = "MOCK_ADAPTERS";

@Global()
@Module({
  imports: [ConfigModule, AuthModule],
  controllers: [
    PersonalGoogleController,
    IntegrationsStatusController,
    IntegrationsGoogleLinkController,
    StripeWebhookController
  ],
  providers: [
    StripeWebhookIdempotencyService,
    StripeWebhookService,
    {
      provide: SecretBox,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new SecretBox(config.get<string | undefined>("INTEGRATION_SECRETS_ENCRYPTION_KEY"))
    },
    AdapterRegistryResolver,
    OAuthPkceStore,
    {
      provide: MOCK_ADAPTERS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        buildAdapterRegistry(integrationEnvSlice(config))
    }
  ],
  exports: [
    MOCK_ADAPTERS,
    AdapterRegistryResolver,
    OAuthPkceStore,
    SecretBox,
    StripeWebhookIdempotencyService,
    StripeWebhookService
  ]
})
export class IntegrationsModule {}
