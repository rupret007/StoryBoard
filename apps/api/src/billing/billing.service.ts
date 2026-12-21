import { BadRequestException, ConflictException, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PLAN_TIERS, type BillingStatusResponse } from "@storyboard/shared";
import { z } from "zod";
import type { Prisma } from "../generated/prisma/client";
import { onStripeCommit, type PreparedStripeEvent, StripeWebhookIdempotencyService } from "../integrations/stripe-webhook-idempotency.service";
import type { StripeWebhookEvent } from "../integrations/stripe-webhook-signature";
import { readGrant } from "../plan/entitlements";
import { PrismaService } from "../prisma/prisma.service";
import { StripeAdapter } from "./adapters/stripe.adapter";

const disconnected = "Billing checkout is ready as soon as Stripe keys are connected.";
const id = z.string().min(1);
const reference = z.union([id, z.object({ id }).transform(value => value.id)]).nullish();
const period = z.number().int().positive().max(8640000000000).nullish();
const items = z.object({ data: z.array(z.object({ price: reference, current_period_end: period })) });
const payload = z.object({ object: z.object({
  id: id.optional(), customer: reference, subscription: reference,
  client_reference_id: id.nullish(), metadata: z.object({ artistId: id.optional() }).nullish(),
  status: z.string().optional(), cancel_at_period_end: z.boolean().optional(),
  payment_status: z.string().optional(),
  current_period_end: period, mode: z.string().optional(),
  items: items.optional(), line_items: items.optional(),
  parent: z.object({ subscription_details: z.object({ subscription: reference }).nullish() }).nullish()
}) });

// Only the verified, server-side preparation step can attach a plan mutation.
const mutation = Symbol("billingMutation");
type PreparedEvent = PreparedStripeEvent & {
  [mutation]?: (tx: Prisma.TransactionClient) => Promise<void>;
};

async function planVersion(db: Pick<Prisma.TransactionClient, "$queryRaw">, artistId: string) {
  const [row] = await db.$queryRaw<Array<{ version: string }>>`
    SELECT xmin::text AS version FROM "ArtistPlan" WHERE "artistId" = ${artistId}
  `;
  return row?.version ?? null;
}

@Injectable()
export class BillingService {
  constructor(private readonly prisma: PrismaService, private readonly stripe: StripeAdapter,
    private readonly config: ConfigService, private readonly receipts: StripeWebhookIdempotencyService) {}

  private readonly log = new Logger(BillingService.name);

  onModuleInit() {
    this.receipts.usePreparation(event => this.prepareWebhook(event));
  }

  async getStatus(artistId: string): Promise<BillingStatusResponse> {
    const { tier, row, billingStatus, grandfathered } = await readGrant(this.prisma.client, artistId);
    const stripeConfigured = this.stripe.isCheckoutConfigured();
    // Beta and pilot grants already include Pro, so they never need to pay while the grant lasts.
    const betaGrant = Boolean(grandfathered) && billingStatus === "waitlist_beta";
    return {
      artistId, tier, tiers: PLAN_TIERS, billingStatus, stripeConfigured,
      portalAvailable: stripeConfigured && Boolean(row?.stripeCustomerId),
      checkoutAvailable: stripeConfigured && !betaGrant && (!row?.stripeSubscriptionId || row.billingStatus === "canceled"),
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

  async handleWebhookEvent(event: PreparedEvent, tx?: Prisma.TransactionClient) {
    const apply = event[mutation];
    if (!apply) return;
    if (!tx) throw new ServiceUnavailableException("Billing transaction required.");
    await apply(tx);
  }

  private async lookupSubscription(subscription: string, boundPrice?: string) {
    try {
      const response = await this.stripe.retrieveSubscription(subscription, boundPrice);
      return payload.parse({ object: response }).object;
    } catch {
      this.log.warn("billing.subscription_lookup_retry");
      throw new ServiceUnavailableException("Could not verify subscription.");
    }
  }

  private async prepareWebhook(event: StripeWebhookEvent): Promise<PreparedEvent> {
    const checkout = event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded";
    const invoice = event.type === "invoice.payment_failed" || event.type === "invoice.paid";
    const created = event.type === "customer.subscription.created";
    const deleted = event.type === "customer.subscription.deleted";
    if (!checkout && !invoice && !created && !deleted && event.type !== "customer.subscription.updated") return event;
    const parsed = payload.safeParse(event.data);
    if (!parsed.success) return event;
    const obj = parsed.data.object;
    const parent = obj.parent?.subscription_details?.subscription;
    const subscription = checkout || invoice ? obj.subscription ?? parent : obj.id;
    if (!subscription || [parent, obj.subscription].some(value => value && value !== subscription)) return event;
    if (checkout && (!obj.customer || !obj.client_reference_id || obj.mode !== "subscription" ||
        !["paid", "no_payment_required"].includes(obj.payment_status ?? ""))) return event;
    if (!this.stripe.isCheckoutConfigured()) throw new ServiceUnavailableException(disconnected);
    const price = this.stripe.priceId;
    if (!price) throw new ServiceUnavailableException(disconnected);
    const db = this.prisma.client;
    const bound = await db.artistPlan.findUnique({ where: { stripeSubscriptionId: subscription } });
    const customer = obj.customer ?? bound?.stripeCustomerId;
    if (!customer) return event;
    const account = await db.artistPlan.findUnique({ where: { stripeCustomerId: customer } });
    const artistId = obj.client_reference_id ?? obj.metadata?.artistId ?? bound?.artistId ?? account?.artistId;
    if (!artistId || [obj.metadata?.artistId, bound?.artistId, account?.artistId].some(id => id && id !== artistId)) return event;
    if (invoice && !bound) return event;
    if (!(await db.artist.findUnique({ where: { id: artistId }, select: { id: true } }))) return event;

    // Capture the version BEFORE reading the grant and making any remote call.
    // A competing commit invalidates this snapshot even for equal-second events.
    const version = await planVersion(db, artistId);
    const current = await db.artistPlan.findUnique({ where: { artistId } });
    if (current?.stripeCustomerId && customer !== current.stripeCustomerId) return event;
    if (!current?.stripeSubscriptionId && current?.plan.trim().toLowerCase() === "pilot") return event;
    const same = current?.stripeSubscriptionId === subscription;
    const boundPrice = same && current?.stripeCustomerId === customer ? current.stripePriceId ?? undefined : undefined;
    const allowedPrice = (value: string) => value === price || value === boundPrice;
    for (const list of [obj.items, obj.line_items]) {
      if (list?.data.some(item => item.price && !allowedPrice(item.price))) return event;
    }
    let verifiedPrice = boundPrice ?? price;
    if (invoice && !same) return event;
    if (same && current?.billingStatus === "canceled") return event;
    const replacing = !same && current?.stripeSubscriptionId;
    if (replacing && (!(checkout || created) || current?.stripeCustomerId !== customer)) return event;

    let status = "canceled";
    let cancelAtPeriodEnd = false;
    let currentPeriodEnd = same ? current?.currentPeriodEnd ?? null : null;
    // Deletion is terminal for a subscription ID. All other deliveries are hints,
    // including Checkout without expanded lines and invoices for previous periods.
    if (!deleted) {
      const live = await this.lookupSubscription(subscription, boundPrice);
      if (live.id !== subscription || live.customer !== customer ||
          (live.metadata?.artistId && live.metadata.artistId !== artistId) ||
          (!same && live.metadata?.artistId !== artistId)) return event;
      status = live.status ?? "";
      if (!["active", "trialing", "past_due", "canceled", "unpaid", "incomplete_expired", "paused", "incomplete"].includes(status)) {
        throw new ServiceUnavailableException("Unknown subscription status.");
      }
      if (status === "incomplete") return event;
      if (replacing) {
        if (status !== "active" && status !== "trialing") return event;
        // Checkout can arrive before the old subscription's deletion.
        if (current?.billingStatus !== "canceled") {
          const previous = await this.lookupSubscription(replacing);
          if (previous.id !== replacing || previous.customer !== customer ||
              (previous.metadata?.artistId && previous.metadata.artistId !== artistId) ||
              !["canceled", "unpaid", "incomplete_expired"].includes(previous.status ?? "")) return event;
        }
      }
      if (["active", "trialing", "past_due"].includes(status)) {
        const item = live.items?.data[0];
        if (!item || live.items?.data.length !== 1 || !item.price || !allowedPrice(item.price)) return event;
        verifiedPrice = item.price;
        if (status === "past_due") {
          // A failed renewal cannot buy another interval or establish a new grant.
          if (!same || current?.plan !== "pro") return event;
        } else {
          const end = item.current_period_end ?? live.current_period_end;
          if (!end) throw new ServiceUnavailableException("Missing subscription period.");
          currentPeriodEnd = new Date(end * 1000);
        }
        cancelAtPeriodEnd = Boolean(live.cancel_at_period_end);
      }
    }
    const canceled = ["canceled", "unpaid", "incomplete_expired"].includes(status);
    const data = {
      plan: canceled || status === "paused" ? "free" : "pro",
      billingStatus: canceled ? "canceled" : status === "past_due" || status === "paused" ? "past_due" : "active",
      stripeCustomerId: customer, stripeSubscriptionId: subscription, stripePriceId: verifiedPrice,
      cancelAtPeriodEnd, currentPeriodEnd
    };
    const grant = current?.plan !== "pro" && status === "active" && currentPeriodEnd &&
      currentPeriodEnd.getTime() > Date.now();
    return {
      ...event,
      ...(grant ? { [onStripeCommit]: () => this.log.log("billing.pro_granted") } : {}),
      [mutation]: async tx => {
        if (await planVersion(tx, artistId) !== version) {
          throw new ServiceUnavailableException("Subscription changed. Retry delivery.");
        }
        // Even an unchanged authoritative snapshot advances xmin so a slower
        // conflicting lookup cannot overwrite it after this receipt commits.
        await tx.artistPlan.upsert({ where: { artistId }, create: { artistId, ...data }, update: data });
      }
    };
  }
}
