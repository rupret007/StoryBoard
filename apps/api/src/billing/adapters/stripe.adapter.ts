import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PLAN_TIERS } from "@storyboard/shared";
import Stripe from "stripe";
import type { StripeWebhookEvent } from "../../integrations/stripe-webhook-signature";

@Injectable()
export class StripeAdapter {
  constructor(private readonly config: ConfigService) {}

  get priceId() { return this.config.get<string>("STRIPE_PRO_PRICE_ID")?.trim(); }
  private get secret() { return this.config.get<string>("STRIPE_WEBHOOK_SECRET")?.trim(); }
  private get key() { return this.config.get<string>("STRIPE_SECRET_KEY")?.trim(); }

  isWebhookConfigured() { return Boolean(this.secret); }
  isCheckoutConfigured() { return Boolean(this.key && this.priceId && this.secret); }

  private client() {
    if (!this.key || !this.isCheckoutConfigured()) throw new ServiceUnavailableException("Stripe is unavailable.");
    return new Stripe(this.key);
  }

  async createCheckoutSession(input: {
    artistId: string; artistName: string; customerId: string | null; successUrl: string; cancelUrl: string; idempotencyKey?: string;
  }) {
    const client = this.client();
    const price = await client.prices.retrieve(this.priceId!);
    if (!price.active || price.currency !== "usd" || price.unit_amount !== PLAN_TIERS.PRO.monthlyPriceCents ||
        price.recurring?.interval !== "month" || price.recurring.interval_count !== 1 ||
        price.recurring.usage_type !== "licensed") {
      throw new ServiceUnavailableException("The monthly Pro price needs to be checked.");
    }
    const metadata = { artistId: input.artistId };
    const session = await client.checkout.sessions.create({
      mode: "subscription", client_reference_id: input.artistId, metadata,
      subscription_data: { metadata }, line_items: [{ price: price.id, quantity: 1 }],
      ...(input.customerId ? { customer: input.customerId } : {}),
      success_url: input.successUrl, cancel_url: input.cancelUrl
    }, input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : undefined);
    if (!session.url) throw new ServiceUnavailableException("Checkout is unavailable.");
    return { url: session.url };
  }

  async createBillingPortalSession(input: { customerId: string; returnUrl: string }) {
    const session = await this.client().billingPortal.sessions.create({
      customer: input.customerId, return_url: input.returnUrl
    });
    return { url: session.url };
  }

  constructWebhookEvent(rawBody: string, signature: string): StripeWebhookEvent {
    if (!this.secret) throw new ServiceUnavailableException();
    return Stripe.webhooks.constructEvent(rawBody, signature, this.secret);
  }
}
