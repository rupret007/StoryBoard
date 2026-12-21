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
    return new Stripe(this.key, { maxNetworkRetries: 1, timeout: 5000 });
  }

  private isProPrice(price: Stripe.Price, allowedId = this.priceId) {
    return price.id === allowedId && price.currency === "usd" &&
      price.unit_amount === PLAN_TIERS.PRO.monthlyPriceCents &&
      price.recurring?.interval === "month" && price.recurring.interval_count === 1 &&
      price.recurring.usage_type === "licensed";
  }

  async retrieveSubscription(id: string, boundPrice?: string) {
    const client = this.client();
    const subscription = await client.subscriptions.retrieve(id);
    const item = subscription.items.data[0];
    // Existing subscribers can keep an archived price, but never a different product.
    const single = item && !subscription.items.has_more && subscription.items.data.length === 1 && item.quantity === 1;
    let pro = single && this.isProPrice(item.price);
    if (single && !pro && boundPrice && boundPrice !== this.priceId && this.isProPrice(item.price, boundPrice)) {
      const configured = await client.prices.retrieve(this.priceId!);
      const productId = (value: Stripe.Price["product"]) => typeof value === "string" ? value : value?.id;
      const product = productId(configured.product);
      pro = configured.id === this.priceId && Boolean(product) && product === productId(item.price.product);
    }
    return {
      id: subscription.id, customer: subscription.customer, metadata: subscription.metadata,
      status: subscription.status, cancel_at_period_end: subscription.cancel_at_period_end,
      items: { data: pro && item ? [{ price: item.price.id, current_period_end: item.current_period_end }] : [] }
    };
  }

  async createCheckoutSession(input: {
    artistId: string; artistName: string; customerId: string | null; successUrl: string; cancelUrl: string; idempotencyKey?: string;
  }) {
    const client = this.client();
    const price = await client.prices.retrieve(this.priceId!);
    if (!price.active || !this.isProPrice(price)) {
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
