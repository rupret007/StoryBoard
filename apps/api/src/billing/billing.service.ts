import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PLAN_TIERS, type BillingStatusResponse } from "@storyboard/shared";
import { z } from "zod";
import type { Prisma } from "../generated/prisma/client";
import type { StripeWebhookEvent } from "../integrations/stripe-webhook-signature";
import { readGrant } from "../plan/entitlements";
import { PrismaService } from "../prisma/prisma.service";
import { StripeAdapter } from "./adapters/stripe.adapter";

const disconnected = "Billing checkout is ready as soon as Stripe keys are connected.";
const id = z.string().min(1);
const reference = z.union([id, z.object({ id }).transform(value => value.id)]).nullish();
const period = z.number().int().positive().nullish();
const payload = z.object({ object: z.object({
  id: id.optional(), customer: reference, subscription: reference,
  client_reference_id: id.nullish(), metadata: z.object({ artistId: id.optional() }).nullish(),
  status: z.string().optional(), cancel_at_period_end: z.boolean().optional(),
  payment_status: z.string().optional(),
  current_period_end: period, mode: z.string().optional(),
  items: z.object({ data: z.array(z.object({ price: reference, current_period_end: period })) }).optional(),
  parent: z.object({ subscription_details: z.object({ subscription: reference }).nullish() }).nullish()
}) });

@Injectable()
export class BillingService {
  constructor(private readonly prisma: PrismaService, private readonly stripe: StripeAdapter,
    private readonly config: ConfigService) {}

  async getStatus(artistId: string): Promise<BillingStatusResponse> {
    const { tier, row, billingStatus, grandfathered } = await readGrant(this.prisma.client, artistId);
    const stripeConfigured = this.stripe.isCheckoutConfigured();
    // Beta and pilot grants already include Pro, so they never need to pay while the grant lasts.
    const betaGrant = Boolean(grandfathered) && billingStatus === "waitlist_beta";
    return {
      artistId, tier, tiers: PLAN_TIERS, billingStatus, stripeConfigured,
      portalAvailable: stripeConfigured && Boolean(row?.stripeCustomerId),
      checkoutAvailable: stripeConfigured && !betaGrant,
      currentPeriodEnd: row?.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
      statusMessage: !stripeConfigured ? disconnected : ({
        active: "Your Pro subscription is active.",
        past_due: "Payment is past due. Update your payment method to keep Pro.",
        canceled: "Your Pro subscription has ended.",
        waitlist_beta: tier === "PRO" ? "Pro is included during beta. No payment is scheduled." : "Free plan. No payment is scheduled."
      })[billingStatus]
    };
  }

  private settingsUrl() {
    if (!this.stripe.isCheckoutConfigured()) {
      throw new ServiceUnavailableException({ code: "stripe_not_configured", message: disconnected });
    }
    return new URL("/settings", this.config.getOrThrow<string>("WEB_URL")).href;
  }

  async createCheckoutSession(artistId: string) {
    const url = this.settingsUrl();
    const { row, grandfathered, billingStatus } = await readGrant(this.prisma.client, artistId);
    if (grandfathered && billingStatus === "waitlist_beta") {
      throw new ConflictException({ code: "beta_grant_active", message: "Pro is included during beta. No payment is needed." });
    }
    if (row?.stripeSubscriptionId && row.billingStatus !== "canceled") {
      throw new ConflictException("This band already has a subscription. Manage billing instead.");
    }
    const artist = await this.prisma.client.artist.findUnique({ where: { id: artistId }, select: { name: true } });
    if (!artist) throw new BadRequestException({ code: "band_not_found", message: "This band no longer exists." });
    return this.stripe.createCheckoutSession({
      artistId, artistName: artist.name, customerId: row?.stripeCustomerId ?? null,
      idempotencyKey: ["bandduder-pro-checkout", artistId, row?.stripeCustomerId ?? "new", row?.stripeSubscriptionId ?? "none", row?.billingStatus ?? "new"].join(":"),
      successUrl: url + "?billing=success", cancelUrl: url + "?billing=canceled"
    });
  }

  async createPortalSession(artistId: string) {
    const returnUrl = this.settingsUrl();
    const { row } = await readGrant(this.prisma.client, artistId);
    if (!row?.stripeCustomerId) {
      throw new BadRequestException({ code: "no_billing_customer", message: "No active Stripe billing profile exists for this band yet." });
    }
    return this.stripe.createBillingPortalSession({ customerId: row.stripeCustomerId, returnUrl });
  }

  async handleWebhookEvent(event: StripeWebhookEvent, tx?: Prisma.TransactionClient) {
    const checkout = event.type === "checkout.session.completed";
    const failed = event.type === "invoice.payment_failed";
    const deleted = event.type === "customer.subscription.deleted";
    const asyncPaid = event.type === "checkout.session.async_payment_succeeded";
    if (!checkout && !asyncPaid && !failed && !deleted && event.type !== "customer.subscription.created" &&
        event.type !== "customer.subscription.updated") return;
    const paidCheckout = checkout || asyncPaid;
    const parsed = payload.safeParse(event.data);
    if (!parsed.success) return;
    const obj = parsed.data.object;
    const customer = obj.customer;
    const subscription = paidCheckout || failed
      ? obj.subscription ?? obj.parent?.subscription_details?.subscription : obj.id;
    if (paidCheckout && !obj.client_reference_id && !obj.metadata?.artistId) return;
    if (paidCheckout && (!customer || !subscription || (obj.mode && obj.mode !== "subscription"))) return;
    // Delayed payment methods complete Checkout before the money arrives. Wait for async_payment_succeeded
    // or the subscription events instead of granting Pro on an unpaid session.
    if (checkout && obj.payment_status && !["paid", "no_payment_required"].includes(obj.payment_status)) return;
    const items = obj.items?.data ?? [];
    const item = (this.stripe.priceId && items.find(entry => entry.price === this.stripe.priceId)) || items[0];
    if (items.length && this.stripe.priceId && !items.some(entry => entry.price === this.stripe.priceId) && !deleted) return;

    const plans = (tx ?? this.prisma.client).artistPlan;
    const byCustomer = customer ? await plans.findUnique({ where: { stripeCustomerId: customer } }) : null;
    const bySubscription = subscription ? await plans.findUnique({ where: { stripeSubscriptionId: subscription } }) : null;
    const artistId = (paidCheckout && obj.client_reference_id) || obj.metadata?.artistId || bySubscription?.artistId || byCustomer?.artistId;
    // Every supplied identity must agree before changing a band's grant.
    if (!artistId || [obj.metadata?.artistId, bySubscription?.artistId, byCustomer?.artistId].some(value => value && value !== artistId)) return;
    const db = tx ?? this.prisma.client;
    if (!(await db.artist.findUnique({ where: { id: artistId }, select: { id: true } }))) return;
    const current = bySubscription ?? byCustomer ?? await plans.findUnique({ where: { artistId } });
    if (current?.stripeCustomerId && customer && current.stripeCustomerId !== customer) return;
    if (current?.stripeSubscriptionId && subscription && current.stripeSubscriptionId !== subscription) {
      // A canceled subscription can still have an ID until the deletion event arrives.
      const replacement = current.billingStatus === "canceled" && customer === current.stripeCustomerId &&
        (paidCheckout || event.type === "customer.subscription.created");
      if (!replacement) return;
    }
    if (failed) {
      if (current && current.billingStatus !== "canceled" && (byCustomer || bySubscription)) {
        await plans.update({ where: { artistId }, data: { billingStatus: "past_due" } });
      }
      return;
    }
    if (!subscription) return;
    // An ended subscription keeps its id as a tombstone, so a late or out-of-order event for that same
    // subscription can never grant Pro again. Only a new subscription id can replace it.
    if (current?.billingStatus === "canceled" && current.stripeSubscriptionId === subscription) return;
    if (paidCheckout && current?.stripeSubscriptionId === subscription && current.billingStatus !== "waitlist_beta") return;
    const status = deleted ? "canceled" : paidCheckout ? "active" : obj.status;
    if (!status || !["active", "trialing", "past_due", "canceled", "unpaid", "incomplete_expired"].includes(status)) return;
    const canceled = ["canceled", "unpaid", "incomplete_expired"].includes(status);
    const end = item?.current_period_end ?? obj.current_period_end;
    const data = {
      plan: canceled ? "free" : "pro",
      billingStatus: canceled ? "canceled" : status === "past_due" ? "past_due" : "active",
      stripeCustomerId: customer ?? current?.stripeCustomerId ?? null,
      stripeSubscriptionId: subscription,
      stripePriceId: item?.price ?? this.stripe.priceId ?? current?.stripePriceId ?? null,
      cancelAtPeriodEnd: !canceled && Boolean(obj.cancel_at_period_end),
      ...(end ? { currentPeriodEnd: new Date(end * 1000) } : paidCheckout ? { currentPeriodEnd: null } : {})
    };
    await plans.upsert({ where: { artistId }, create: { artistId, ...data }, update: data });
  }
}
