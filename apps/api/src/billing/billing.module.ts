import { Module, type OnModuleInit } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { StripeWebhookService } from "../integrations/stripe-webhook.service";
import { PrismaModule } from "../prisma/prisma.module";
import { StripeAdapter } from "./adapters/stripe.adapter";
import { BillingController } from "./billing.controller";
import { BillingService } from "./billing.service";

@Module({
  imports: [AuthModule, PrismaModule, IntegrationsModule],
  controllers: [BillingController],
  providers: [BillingService, StripeAdapter]
})
export class BillingModule implements OnModuleInit {
  constructor(private readonly hooks: StripeWebhookService, private readonly billing: BillingService) {}

  onModuleInit() {
    this.hooks.useProcessor(async (event, tx) => {
      await this.billing.handleWebhookEvent(event, tx);
      return { acknowledged: true, eventId: event.id, type: event.type };
    });
  }
}
